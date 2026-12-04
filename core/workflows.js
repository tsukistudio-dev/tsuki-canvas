// ComfyUI workflow import. Accepts the API-format JSON (ComfyUI menu: Save (API Format)). Stored locally, analysed
// for the models and nodes it needs, and run through the ComfyUI backend with the prompt, negative prompt and seed
// from the app substituted in. The workflow's own graph is otherwise left exactly as the user built it.
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './paths.js';

export const workflowsDir = path.join(DATA, 'workflows');
const LOADERS = {
  CheckpointLoaderSimple: [['ckpt_name', 'checkpoints']], CheckpointLoader: [['ckpt_name', 'checkpoints']], ImageOnlyCheckpointLoader: [['ckpt_name', 'checkpoints']],
  UNETLoader: [['unet_name', 'checkpoints']], LoraLoader: [['lora_name', 'loras']], LoraLoaderModelOnly: [['lora_name', 'loras']],
  VAELoader: [['vae_name', 'vae']], ControlNetLoader: [['control_net_name', 'controlnet']], DiffControlNetLoader: [['control_net_name', 'controlnet']],
  CLIPLoader: [['clip_name', 'encoders']], DualCLIPLoader: [['clip_name1', 'encoders'], ['clip_name2', 'encoders']], TripleCLIPLoader: [['clip_name1', 'encoders'], ['clip_name2', 'encoders'], ['clip_name3', 'encoders']],
  CLIPVisionLoader: [['clip_name', 'encoders']], UpscaleModelLoader: [['model_name', 'upscalers']], IPAdapterModelLoader: [['ipadapter_file', 'ipadapter']],
};
const SAMPLERS = new Set(['KSampler', 'KSamplerAdvanced']);
const safeName = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

export function parseWorkflow(text) {
  let j;
  try { j = typeof text === 'string' ? JSON.parse(text) : text; } catch { throw new Error('That is not valid JSON.'); }
  if (j && Array.isArray(j.nodes) && Array.isArray(j.links)) throw new Error('This is a ComfyUI editor-format file. In ComfyUI choose "Save (API Format)" (enable Dev mode options in its settings) and import that file.');
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('Not a ComfyUI API-format workflow.');
  const ids = Object.keys(j);
  if (!ids.length || !ids.every((id) => j[id] && typeof j[id] === 'object' && typeof j[id].class_type === 'string' && j[id].inputs && typeof j[id].inputs === 'object')) throw new Error('Not a ComfyUI API-format workflow (each node needs class_type and inputs).');
  if (ids.length > 2000) throw new Error('Workflow too large.');
  return j;
}

export function analyzeWorkflow(wf) {
  const classes = {}; const models = []; const images = []; const prompts = []; let sampler = null;
  for (const [id, n] of Object.entries(wf)) {
    classes[n.class_type] = (classes[n.class_type] || 0) + 1;
    for (const [field, kind] of LOADERS[n.class_type] || []) if (typeof n.inputs[field] === 'string') models.push({ node: id, class: n.class_type, kind, name: n.inputs[field] });
    if (n.class_type === 'LoadImage' || n.class_type === 'LoadImageMask') images.push(id);
    if (SAMPLERS.has(n.class_type)) sampler = sampler || { node: id, seedField: n.class_type === 'KSampler' ? 'seed' : 'noise_seed', seed: n.inputs.seed ?? n.inputs.noise_seed, steps: n.inputs.steps, cfg: n.inputs.cfg, sampler_name: n.inputs.sampler_name, positive: Array.isArray(n.inputs.positive) ? String(n.inputs.positive[0]) : null, negative: Array.isArray(n.inputs.negative) ? String(n.inputs.negative[0]) : null };
    if (n.class_type === 'CLIPTextEncode' && typeof n.inputs.text === 'string') prompts.push({ node: id, text: n.inputs.text });
  }
  // Follow the sampler's positive/negative links back to a text node (through ControlNet apply nodes etc.)
  const trace = (id, depth = 0) => { const n = wf[id]; if (!n || depth > 12) return null; if (n.class_type === 'CLIPTextEncode' && typeof n.inputs.text === 'string') return id; for (const f of ['conditioning', 'positive', 'negative']) if (Array.isArray(n.inputs[f])) { const r = trace(String(n.inputs[f][0]), depth + 1); if (r) return r; } return null; };
  const pos = sampler?.positive ? trace(sampler.positive) : null, neg = sampler?.negative ? trace(sampler.negative) : null;
  const latent = Object.entries(wf).find(([, n]) => n.class_type === 'EmptyLatentImage' || n.class_type === 'EmptySD3LatentImage');
  return { nodeCount: Object.keys(wf).length, classes, models, loadImageNodes: images, sampler: sampler && { seed: sampler.seed, steps: sampler.steps, cfg: sampler.cfg, sampler_name: sampler.sampler_name }, positiveNode: pos, negativeNode: neg && neg !== pos ? neg : null, latentNode: latent ? latent[0] : null,
    promptText: prompts.map((p) => p.text), canRun: !!(sampler && pos), problems: [!sampler ? 'No KSampler node found, so the app cannot set the seed.' : null, sampler && !pos ? 'Could not find the positive prompt node.' : null].filter(Boolean) };
}

export function saveWorkflow(name, text) {
  const wf = parseWorkflow(text);
  const id = safeName(name) || 'workflow';
  fs.mkdirSync(workflowsDir, { recursive: true });
  fs.writeFileSync(path.join(workflowsDir, id + '.json'), JSON.stringify(wf));
  return { id, analysis: analyzeWorkflow(wf) };
}
export function loadWorkflow(id) {
  const f = path.join(workflowsDir, safeName(id) + '.json');
  if (!fs.existsSync(f)) throw new Error(`Workflow not found: ${id}`);
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}
export function listWorkflows() {
  try { return fs.readdirSync(workflowsDir).filter((f) => f.endsWith('.json')).map((f) => { const id = f.slice(0, -5); try { const a = analyzeWorkflow(loadWorkflow(id)); return { id, nodeCount: a.nodeCount, canRun: a.canRun, models: a.models.length }; } catch { return { id, broken: true }; } }); } catch { return []; }
}
export function deleteWorkflow(id) { fs.rmSync(path.join(workflowsDir, safeName(id) + '.json'), { force: true }); }

// Text the safeguards must see: everything the workflow would send to the model, not only what the user typed.
export function workflowText(wf) { return Object.values(wf).filter((n) => n.class_type === 'CLIPTextEncode' && typeof n.inputs.text === 'string').map((n) => n.inputs.text).join(' \n '); }

// Substitute the app's prompt, negative prompt, seed and (optionally) size/steps/cfg into a copy of the workflow.
export function applyWorkflow(wf, req, seed, uploads = {}) {
  const g = structuredClone(wf); const a = analyzeWorkflow(g);
  const sm = Object.entries(g).find(([, n]) => SAMPLERS.has(n.class_type));
  if (!sm) throw new Error('The workflow has no KSampler node.');
  const [sid, sn] = sm;
  if (a.positiveNode && req.prompt) g[a.positiveNode].inputs.text = req.prompt;
  if (a.negativeNode && req.negative) g[a.negativeNode].inputs.text = req.negative;
  sn.inputs[sn.class_type === 'KSampler' ? 'seed' : 'noise_seed'] = seed;
  if (req.workflowOverride) {
    if (req.steps) sn.inputs.steps = req.steps; if (req.cfg != null) sn.inputs.cfg = req.cfg;
    if (a.latentNode) { g[a.latentNode].inputs.width = req.width; g[a.latentNode].inputs.height = req.height; }
  }
  if (uploads.init && a.loadImageNodes.length) { const li = a.loadImageNodes.find((i) => g[i].class_type === 'LoadImage'); if (li) g[li].inputs.image = uploads.init; }
  void sid;
  return g;
}

// Compare a workflow to a live ComfyUI server: missing custom nodes and missing model files.
export async function checkOnServer(a, { base, headers, httpJson }) {
  const info = await httpJson(`${base}/object_info`, { headers, signal: AbortSignal.timeout(20000) });
  const missingNodes = Object.keys(a.classes).filter((c) => !info[c]);
  const missingModels = [];
  for (const m of a.models) {
    const field = (LOADERS[m.class] || []).find(([, k]) => k === m.kind)?.[0];
    const opts = info[m.class]?.input?.required?.[field]?.[0];
    if (Array.isArray(opts) && !opts.includes(m.name)) missingModels.push(m);
  }
  return { missingNodes, missingModels, ok: !missingNodes.length && !missingModels.length };
}
