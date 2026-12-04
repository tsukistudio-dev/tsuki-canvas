// Backend: AUTOMATIC1111 / Forge / SD.Next style REST API (/sdapi/v1/*), local or remote.
import { dataUrlToBuffer, authHeaders, httpJson, randomSeed } from './util.js';

const SAMPLER = { euler_a: 'Euler a', euler: 'Euler', heun: 'Heun', 'dpm++2m': 'DPM++ 2M', 'dpm++2s_a': 'DPM++ 2S a', lcm: 'LCM', dpm2: 'DPM2', ddim_trailing: 'DDIM' };
const b64 = (u) => u.replace(/^data:[^,]+,/, '');

export function buildPayload(req, seed) {
  let prompt = req.prompt;
  for (const l of req.loras || []) prompt += ` <lora:${l.name.replace(/\.[^.]+$/, '')}:${l.weight ?? 1}>`;
  const p = {
    prompt, negative_prompt: req.negative || '', seed, steps: req.steps, cfg_scale: req.cfg, width: req.width, height: req.height,
    sampler_name: SAMPLER[req.sampler] || 'Euler a', batch_size: 1, n_iter: 1,
    override_settings: { sd_model_checkpoint: req.model, ...(req.vae ? { sd_vae: req.vae } : {}), ...(req.clipSkip ? { CLIP_stop_at_last_layers: req.clipSkip } : {}) },
  };
  if (req.controlnet?.model) {
    p.alwayson_scripts = { controlnet: { args: [{ enabled: true, image: b64(req.controlnet.image), model: req.controlnet.model, module: req.controlnet.module || 'none', weight: req.controlnet.strength ?? 0.9 }] } };
  }
  if (req.init) {
    p.init_images = [b64(req.init)];
    p.denoising_strength = req.strength ?? (req.mask ? 1 : 0.7);
    if (req.mask) Object.assign(p, { mask: b64(req.mask), inpainting_fill: 1, inpaint_full_res: false, mask_blur: 6 });
  }
  return p;
}

export async function generate(req, ctx) {
  const { settings, signal, progress } = ctx;
  const base = settings.a1111.url.replace(/\/$/, '');
  const headers = { 'Content-Type': 'application/json', ...authHeaders(settings.a1111.authHeader) };
  const out = [];
  if (req.mode === 'upscale') {
    const r = await httpJson(`${base}/sdapi/v1/extra-single-image`, { method: 'POST', headers, signal, body: JSON.stringify({ image: b64(req.init), upscaling_resize: 4, upscaler_1: req.upscaleModel || 'R-ESRGAN 4x+' }) });
    return [{ buffer: Buffer.from(r.image, 'base64'), seed: 0, ext: 'png' }];
  }
  for (let i = 0; i < req.batch; i++) {
    const seed = req.seed >= 0 ? req.seed + i : randomSeed();
    const r = await httpJson(`${base}/sdapi/v1/${req.init ? 'img2img' : 'txt2img'}`, { method: 'POST', headers, signal, body: JSON.stringify(buildPayload(req, seed)) });
    if (!r.images?.[0]) throw new Error('A1111 returned no image');
    out.push({ buffer: Buffer.from(r.images[0], 'base64'), seed, ext: 'png' });
    progress((i + 1) / req.batch, `Image ${i + 1}/${req.batch} done`);
  }
  return out;
}
export async function test(settings) {
  try {
    const base = settings.a1111.url.replace(/\/$/, '');
    const m = await httpJson(`${base}/sdapi/v1/sd-models`, { headers: authHeaders(settings.a1111.authHeader), signal: AbortSignal.timeout(6000) });
    return { ok: true, message: `A1111-compatible API reachable, ${m.length} checkpoints`, models: m.map((x) => x.title) };
  } catch (e) { return { ok: false, message: e.message }; }
}
