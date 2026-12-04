// Backend: ComfyUI (local or remote, including Colab/Kaggle tunnels). Uses the documented HTTP API:
// POST /prompt, GET /history/{id}, GET /view, POST /upload/image, GET /object_info.
import { applyWorkflow, loadWorkflow } from '../workflows.js';
import { dataUrlToBuffer, authHeaders, httpJson, sleep, randomSeed } from './util.js';

const SAMPLER_MAP = { euler_a: 'euler_ancestral', 'dpm++2m': 'dpmpp_2m', 'dpm++2s_a': 'dpmpp_2s_ancestral', 'dpm++2mv2': 'dpmpp_2m', dpm2: 'dpm_2', ddim_trailing: 'ddim', tcd: 'euler' };

export function buildWorkflow(req, seed, uploads) {
  const g = {};
  let n = 0;
  const add = (class_type, inputs) => { const id = String(++n); g[id] = { class_type, inputs }; return id; };
  const flux = req.family === 'flux';
  let model, clip, vae;
  if (req.mode === 'upscale') {
    const img = add('LoadImage', { image: uploads.init });
    const up = add('UpscaleModelLoader', { model_name: req.upscaleModel });
    const out = add('ImageUpscaleWithModel', { upscale_model: [up, 0], image: [img, 0] });
    add('SaveImage', { images: [out, 0], filename_prefix: 'tsuki' });
    return g;
  }
  const ck = add('CheckpointLoaderSimple', { ckpt_name: req.model });
  model = [ck, 0]; clip = [ck, 1]; vae = [ck, 2];
  if (req.vae) { const v = add('VAELoader', { vae_name: req.vae }); vae = [v, 0]; }
  for (const l of req.loras || []) {
    const lo = add('LoraLoader', { model, clip, lora_name: l.name, strength_model: l.weight ?? 1, strength_clip: l.weight ?? 1 });
    model = [lo, 0]; clip = [lo, 1];
  }
  if (req.clipSkip > 1) { const cs = add('CLIPSetLastLayer', { clip, stop_at_clip_layer: -req.clipSkip }); clip = [cs, 0]; }
  const pos = add('CLIPTextEncode', { text: req.prompt, clip });
  const neg = add('CLIPTextEncode', { text: req.negative || '', clip });
  let positive = [pos, 0], negative = [neg, 0];
  if (flux) { const fg = add('FluxGuidance', { conditioning: positive, guidance: req.cfg || 3.5 }); positive = [fg, 0]; }
  if (req.controlnet?.model) {
    const cl = add('ControlNetLoader', { control_net_name: req.controlnet.model });
    const ci = add('LoadImage', { image: uploads.control });
    const ap = add('ControlNetApplyAdvanced', { positive, negative, control_net: [cl, 0], image: [ci, 0], strength: req.controlnet.strength ?? 0.9, start_percent: 0, end_percent: 1, vae });
    positive = [ap, 0]; negative = [ap, 1];
  }
  let latent, denoise = 1;
  if (req.init) {
    const img = add('LoadImage', { image: uploads.init });
    latent = [add('VAEEncode', { pixels: [img, 0], vae }), 0];
    if (req.mask) {
      const m = add('LoadImageMask', { image: uploads.mask, channel: 'red' });
      const grow = add('GrowMask', { mask: [m, 0], expand: 6, tapered_corners: true });
      latent = [add('SetLatentNoiseMask', { samples: latent, mask: [grow, 0] }), 0];
      denoise = req.strength ?? 1;
    } else denoise = req.strength ?? 0.7;
  } else latent = [add('EmptyLatentImage', { width: req.width, height: req.height, batch_size: 1 }), 0];
  const ks = add('KSampler', {
    model, positive, negative, latent_image: latent, seed, steps: req.steps, cfg: flux ? 1 : req.cfg,
    sampler_name: SAMPLER_MAP[req.sampler] || req.sampler || 'euler', scheduler: ['normal', 'karras', 'exponential', 'simple', 'sgm_uniform', 'ddim_uniform', 'beta'].includes(req.scheduler) ? req.scheduler : 'normal', denoise,
  });
  const dec = add('VAEDecode', { samples: [ks, 0], vae });
  add('SaveImage', { images: [dec, 0], filename_prefix: 'tsuki' });
  return g;
}

async function upload(base, headers, dataUrl) {
  const { buf, mime } = dataUrlToBuffer(dataUrl);
  const fd = new FormData();
  const name = `tsuki_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.png`;
  fd.append('image', new Blob([buf], { type: mime }), name);
  fd.append('overwrite', 'true');
  const r = await httpJson(`${base}/upload/image`, { method: 'POST', body: fd, headers });
  return r.subfolder ? `${r.subfolder}/${r.name}` : r.name;
}

export async function generate(req, ctx) {
  const { settings, signal, progress } = ctx;
  const base = settings.comfyui.url.replace(/\/$/, '');
  const headers = authHeaders(settings.comfyui.authHeader);
  const uploads = {};
  if (req.init) uploads.init = await upload(base, headers, req.init);
  if (req.mask) uploads.mask = await upload(base, headers, req.mask);
  if (req.controlnet?.image) uploads.control = await upload(base, headers, req.controlnet.image);
  const out = [];
  const n = req.mode === 'upscale' ? 1 : req.batch;
  for (let i = 0; i < n; i++) {
    const seed = req.seed >= 0 ? req.seed + i : randomSeed();
    const wf = req.workflow ? applyWorkflow(loadWorkflow(req.workflow), req, seed, uploads) : buildWorkflow(req, seed, uploads);
    const q = await httpJson(`${base}/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ prompt: wf, client_id: 'tsuki-canvas' }), signal });
    const pid = q.prompt_id;
    let entry;
    for (let t = 0; t < 7200; t++) {
      await sleep(t < 20 ? 500 : 1500, signal);
      const h = await httpJson(`${base}/history/${pid}`, { headers, signal });
      entry = h[pid];
      if (entry?.status?.status_str === 'error') throw new Error('ComfyUI reported an error: ' + JSON.stringify(entry.status.messages?.slice(-1)).slice(0, 400));
      if (entry?.outputs && Object.keys(entry.outputs).length) break;
      progress((i + Math.min(0.9, t / 120)) / n, `ComfyUI: image ${i + 1}/${n} running`);
    }
    const imgs = Object.values(entry.outputs).flatMap((o) => o.images || []);
    if (!imgs.length) throw new Error('ComfyUI returned no images');
    const im = imgs[0];
    const r = await fetch(`${base}/view?filename=${encodeURIComponent(im.filename)}&subfolder=${encodeURIComponent(im.subfolder || '')}&type=${im.type || 'output'}`, { headers, signal });
    if (!r.ok) throw new Error(`ComfyUI /view failed: HTTP ${r.status}`);
    out.push({ buffer: Buffer.from(await r.arrayBuffer()), seed, ext: 'png' });
    progress((i + 1) / n, `Image ${i + 1}/${n} done`);
  }
  return out;
}

export async function test(settings) {
  try {
    const base = settings.comfyui.url.replace(/\/$/, '');
    const s = await httpJson(`${base}/system_stats`, { headers: authHeaders(settings.comfyui.authHeader), signal: AbortSignal.timeout(6000) });
    return { ok: true, message: `ComfyUI ${s.system?.comfyui_version || ''} reachable`, devices: s.devices?.map((d) => d.name) };
  } catch (e) { return { ok: false, message: e.message }; }
}

export async function listRemoteModels(settings) {
  const base = settings.comfyui.url.replace(/\/$/, '');
  const info = await httpJson(`${base}/object_info`, { headers: authHeaders(settings.comfyui.authHeader), signal: AbortSignal.timeout(15000) });
  const pick = (node, field) => info[node]?.input?.required?.[field]?.[0] || [];
  return {
    checkpoints: pick('CheckpointLoaderSimple', 'ckpt_name'), loras: pick('LoraLoader', 'lora_name'),
    controlnet: pick('ControlNetLoader', 'control_net_name'), vae: pick('VAELoader', 'vae_name'),
    upscalers: pick('UpscaleModelLoader', 'model_name'),
  };
}
