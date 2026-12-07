// Job queue + request normalisation + provider routing.
import { EventEmitter } from 'node:events';
import { loadSettings } from './settings.js';
import { detectHardware } from './hardware.js';
import { saveImage, newId } from './history.js';
import { checkRequest, isRestricted, backendCapability, RATINGS } from './safeguards.js';
import { saveMature, requireWritable } from './private.js';
import { loadWorkflow, analyzeWorkflow, workflowText } from './workflows.js';
import { compatible } from './inspect.js';
import { inspectWithRules } from './importer.js';
import { resolveModel, detectFamily } from './models.js';
import { suggestFor } from './quality.js';
import * as sdcpp from './providers/sdcpp.js';
import * as comfyui from './providers/comfyui.js';
import * as a1111 from './providers/a1111.js';
import * as openai from './providers/openai.js';

export const providers = { sdcpp, comfyui, a1111, openai };
let hwCache;
export async function hardware(force) { if (!hwCache || force) hwCache = await detectHardware(); return hwCache; }

const MODES = ['txt2img', 'img2img', 'inpaint', 'outpaint', 'upscale'];

export function applyCharacter(req, ch) {
  if (!ch) return req;
  const r = { ...req };
  r.prompt = [ch.prompt, req.prompt].filter(Boolean).join(', ');
  r.negative = [ch.negative, req.negative].filter(Boolean).join(', ');
  r.loras = [...(ch.loras || []), ...(req.loras || [])];
  if (ch.model && !req.model) r.model = ch.model;
  if (ch.lockSeed && (r.seed ?? -1) < 0 && ch.seed >= 0) r.seed = ch.seed;
  // A reference image steers txt2img as a light img2img (same face/outfit layout), only when requested.
  if (ch.useReference && ch.referenceImage && r.mode === 'txt2img') {
    r.mode = 'img2img'; r.init = ch.referenceImage; r.strength = ch.referenceStrength ?? 0.75;
  }
  return r;
}

// The family of the chosen checkpoint, or '' when the model is unknown or not installed.
function familyOf(settings, model) {
  try { return detectFamily(resolveModel(settings, 'checkpoints', model)); } catch { return ''; }
}

export function normalize(input, settings, character) {
  let req = { ...input };
  if (!MODES.includes(req.mode)) req.mode = 'txt2img';
  req = applyCharacter(req, character);
  const d = settings.defaults;
  // Model-aware fallbacks: a caller that leaves size, steps, CFG or the negative prompt out gets the
  // settings that suit that model, not the generic 512/20/empty ones. The UI sends explicit values.
  const sug = req.model ? suggestFor({ family: familyOf(settings, req.model), name: req.model }) : null;
  const num = (v, def, min, max) => Math.min(max, Math.max(min, Number.isFinite(+v) && v !== '' && v != null ? +v : def));
  const out = {
    ...req,
    prompt: String(req.prompt || '').trim(),
    negative: String(req.negative ?? sug?.negative ?? d.negative ?? '').trim(),
    width: Math.round(num(req.width, sug?.width ?? d.width, 64, 4096) / 8) * 8,
    height: Math.round(num(req.height, sug?.height ?? d.height, 64, 4096) / 8) * 8,
    steps: Math.round(num(req.steps, sug?.steps ?? d.steps, 1, 150)),
    cfg: num(req.cfg, sug?.cfg ?? d.cfg, 0, 30),
    seed: Math.round(num(req.seed, -1, -1, 2 ** 32 - 1)),
    batch: Math.round(num(req.batch, 1, 1, 64)),
    sampler: req.sampler || sug?.sampler || d.sampler,
    loras: (req.loras || []).filter((l) => l?.name).map((l) => ({ name: l.name, weight: num(l.weight, 1, -2, 3) })),
  };
  if (out.mode === 'outpaint') out.mode = 'inpaint';
  if (out.mode !== 'upscale' && !out.prompt && !out.init) throw new Error('Write a prompt first.');
  if (out.mode === 'img2img' && !out.init) throw new Error('Image-to-image needs an input image.');
  if (out.mode === 'inpaint' && !(out.init && out.mask)) throw new Error('Inpainting needs an image and a mask.');
  if (out.mode === 'upscale' && !out.init) throw new Error('Upscaling needs an input image.');
  return out;
}

// Refuse a certain base-model mismatch (for example an SDXL LoRA on an SD 1.5 checkpoint) before the engine wastes minutes on garbage.
function checkLocalCompat(settings, req) {
  if (!req.model) return;
  let ck;
  try { ck = inspectWithRules(resolveModel(settings, 'checkpoints', req.model)); } catch { return; }
  const pairs = [...(req.loras || []).map((l) => ['loras', l.name]), ...(req.controlnet?.model ? [['controlnet', req.controlnet.model]] : [])];
  for (const [kind, name] of pairs) {
    let aux; try { aux = inspectWithRules(resolveModel(settings, kind, name)); } catch { continue; }
    const c = compatible(aux, ck);
    if (!c.ok && c.certain) throw new Error(`Incompatible model: "${name}" (${kind}). ${c.reason} Pick a matching one, or send ignoreCompat to override.`);
  }
}

export class Engine extends EventEmitter {
  constructor(stores) {
    super();
    this.jobs = new Map();
    this.queue = [];
    this.running = false;
    this.stores = stores;
  }
  submit(input) {
    const settings = loadSettings();
    const character = input.characterId ? this.stores.characters.get(input.characterId) : null;
    if (input.characterId && !character) throw new Error('Character not found');
    const backend = input.backend || settings.backend;
    if (!providers[backend]) throw new Error(`Unknown backend ${backend}`);
    // Safeguards run on the raw request AND the merged request, before anything is queued.
    const rating = RATINGS.includes(input.rating) ? input.rating : 'sfw';
    // A ComfyUI workflow can carry its own prompt text and images: the safeguards must see those too.
    const wfExtra = {};
    if (input.workflow) {
      if (backend !== 'comfyui') throw new Error('Workflows run on the ComfyUI backend only.');
      const wf = loadWorkflow(input.workflow);
      wfExtra.extraText = workflowText(wf); wfExtra.hasWorkflowImage = analyzeWorkflow(wf).loadImageNodes.length > 0;
    }
    checkRequest({ ...input, ...wfExtra, rating }, character, settings);
    const req = normalize({ ...input, rating }, settings, character);
    Object.assign(req, wfExtra);
    if (backend === 'sdcpp' && input.ignoreCompat !== true && req.mode !== 'upscale') checkLocalCompat(settings, req);
    req.rating = rating; req.attestOriginal = input.attestOriginal === true;
    checkRequest(req, character, settings);
    if (isRestricted(rating)) {
      const cap = backendCapability(backend, settings);
      if (!cap.restricted) throw new Error(`The "${backend}" backend does not allow this content (${cap.note}) Use a local backend.`);
      if (cap.remoteConsent && !(settings.adult.allowRemote && input.allowRemote === true)) throw new Error('This backend is remote. Non-SFW prompts and images would leave this computer. Turn on "Allow remote processing for mature content" in Settings and confirm it for this request.');
      requireWritable();
    }
    const job = { id: newId(), status: 'queued', progress: 0, message: 'Queued', backend, req, results: [], error: null, created: Date.now(), ctrl: new AbortController() };
    this.jobs.set(job.id, job);
    this.queue.push(job);
    this.emit('job', this.view(job));
    this.pump();
    return this.view(job);
  }
  view(j) { const { ctrl, req, ...rest } = j; return { ...rest, request: { ...req, init: req.init ? '[image]' : undefined, mask: req.mask ? '[mask]' : undefined, refs: undefined, controlnet: req.controlnet ? { ...req.controlnet, image: '[image]' } : undefined } }; }
  get(id) { const j = this.jobs.get(id); return j && this.view(j); }
  list() { return [...this.jobs.values()].map((j) => this.view(j)).sort((a, b) => b.created - a.created).slice(0, 50); }
  cancel(id) {
    const j = this.jobs.get(id);
    if (!j) return false;
    j.ctrl.abort();
    if (j.status === 'queued') { j.status = 'cancelled'; j.message = 'Cancelled'; this.queue = this.queue.filter((x) => x !== j); this.emit('job', this.view(j)); }
    return true;
  }
  async pump() {
    if (this.running) return;
    this.running = true;
    while (this.queue.length) {
      const job = this.queue.shift();
      if (job.status === 'cancelled') continue;
      await this.run(job);
    }
    this.running = false;
  }
  async run(job) {
    const settings = loadSettings();
    job.status = 'running'; job.message = 'Starting'; this.emit('job', this.view(job));
    const t0 = Date.now();
    try {
      const hw = await hardware();
      const progress = (f, m) => { job.progress = Math.max(0, Math.min(1, f)); job.message = m; this.emit('job', this.view(job)); };
      const imgs = await providers[job.backend].generate(job.req, { settings, hw, signal: job.ctrl.signal, progress });
      const { init, mask, refs, controlnet, ...meta } = job.req;
      for (const im of imgs) {
        const save = isRestricted(job.req.rating) ? saveMature : saveImage;
        const rec = save(im.buffer, { ...meta, seed: im.seed, backend: job.backend, durationSec: Math.round((Date.now() - t0) / 1000), controlnet: controlnet ? { ...controlnet, image: undefined } : undefined, hadInit: !!init, hadMask: !!mask, rating: job.req.rating || 'sfw', characterId: job.req.characterId }, im.ext);
        job.results.push(rec);
      }
      job.status = 'done'; job.progress = 1; job.message = `Done in ${Math.round((Date.now() - t0) / 1000)}s`;
    } catch (e) {
      job.status = job.ctrl.signal.aborted ? 'cancelled' : 'error';
      job.error = e.message; job.message = job.status === 'cancelled' ? 'Cancelled' : e.message;
    }
    this.emit('job', this.view(job));
  }
}
