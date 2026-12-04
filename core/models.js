import fs from 'node:fs';
import path from 'node:path';
import { dirs, MODEL_KINDS } from './paths.js';

const EXT = new Set(['.safetensors', '.gguf', '.ckpt', '.pt', '.pth', '.bin', '.sft']);

export function modelsRoot(settings) { return settings.modelsDir || dirs.models; }

// Read the JSON header of a .safetensors file (no weights are loaded).
function safetensorsKeys(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const lenBuf = Buffer.alloc(8);
    fs.readSync(fd, lenBuf, 0, 8, 0);
    const len = Number(lenBuf.readBigUInt64LE());
    if (len <= 0 || len > 64 * 1024 * 1024) return null;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 8);
    const header = JSON.parse(buf.toString('utf8'));
    return Object.keys(header);
  } catch { return null; } finally { fs.closeSync(fd); }
}

// Facts we can actually read: safetensors __metadata__ (if the author wrote any), license from our catalog.
// We do NOT know what a model can or cannot draw. That is shown as "unknown" unless the user records a note.
function safetensorsMeta(file) {
  if (!/\.(safetensors|sft)$/i.test(file)) return {};
  const fd = fs.openSync(file, 'r');
  try {
    const lb = Buffer.alloc(8); fs.readSync(fd, lb, 0, 8, 0);
    const len = Number(lb.readBigUInt64LE()); if (len <= 0 || len > 64 * 1024 * 1024) return {};
    const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, 8);
    const md = JSON.parse(buf.toString('utf8')).__metadata__ || {};
    const pick = {};
    for (const k of ['modelspec.title', 'modelspec.author', 'modelspec.license', 'modelspec.architecture', 'ss_base_model_version', 'ss_sd_model_name', 'ss_network_module', 'ss_output_name']) if (md[k]) pick[k] = String(md[k]).slice(0, 120);
    return pick;
  } catch { return {}; } finally { fs.closeSync(fd); }
}
export function modelInfo(file, catalog, notes) {
  const base = path.basename(file);
  const cat = catalog.find((c) => (c.saveAs || c.file) === base);
  const note = notes[base] || null;
  return {
    license: cat?.license || null, source: cat ? `huggingface.co/${cat.repo}` : null,
    metadata: safetensorsMeta(file),
    userNote: note, // { tags: [...], text } written by the user, shown as "declared by you"
    contentSupport: note?.tags?.length ? { status: 'declared by you', tags: note.tags } : { status: 'unknown', tags: [] },
  };
}

export function detectFamily(file, size) {
  const name = path.basename(file).toLowerCase();
  let family = 'unknown';
  if (file.toLowerCase().endsWith('.safetensors') || file.toLowerCase().endsWith('.sft')) {
    const keys = safetensorsKeys(file);
    if (keys) {
      const has = (s) => keys.some((k) => k.includes(s));
      if (has('double_blocks') || has('single_blocks')) family = 'flux';
      else if (has('conditioner.embedders.1') || has('label_emb') || has('add_embedding')) family = 'sdxl';
      else if (has('joint_blocks')) family = 'sd3';
      else if (has('cond_stage_model.model.ln_final') || has('text_model.encoder.layers.23')) family = 'sd2';
      else if (has('input_blocks') || has('down_blocks') || has('lora_unet') || has('lora_te')) family = 'sd1';
      if (has('lora_te2') || has('text_encoder_2')) family = 'sdxl';
    }
  }
  if (family === 'unknown') {
    if (/flux/.test(name)) family = 'flux';
    else if (/sdxl|xl[-_]|pony/.test(name)) family = 'sdxl';
    else if (/sd3/.test(name)) family = 'sd3';
    else if (/turbo|v1-5|sd15|sd1\.5|bk-sdm|sd_1|stable-diffusion-v1|inpaint/.test(name)) family = 'sd1';
    else if (size && size > 5e9 && name.endsWith('.gguf')) family = 'sdxl';
  }
  return family;
}

function walk(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

export function listModels(settings, notes = {}) {
  const root = modelsRoot(settings);
  const out = {};
  for (const [key, folder] of Object.entries(MODEL_KINDS)) {
    const base = path.join(root, folder);
    out[key] = walk(base).map((p) => {
      const st = fs.statSync(p);
      const rel = path.relative(base, p).split(path.sep).join('/');
      const quant = (path.basename(p).match(/(q\d(?:_[kK])?(?:_[a-z0-9])?|f16|fp16|f32|bf16|fp8)/i) || [])[1] || '';
      return {
        name: rel, path: p, sizeMB: Math.round(st.size / 1048576), kind: key,
        family: ['checkpoints', 'loras', 'controlnet'].includes(key) ? detectFamily(p, st.size) : undefined,
        quant: quant.toLowerCase(), modified: st.mtimeMs, info: modelInfo(p, CATALOG, notes),
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  return out;
}

export function resolveModel(settings, kind, name) {
  if (!name) return '';
  if (path.isAbsolute(name) && fs.existsSync(name)) return name;
  const p = path.join(modelsRoot(settings), MODEL_KINDS[kind], name);
  if (!p.startsWith(path.join(modelsRoot(settings), MODEL_KINDS[kind]))) throw new Error('Invalid model path');
  if (!fs.existsSync(p)) throw new Error(`Model not found: ${kind}/${name}`);
  return p;
}

// Import from local storage: copy (default), or hard link / symlink to avoid duplicating big files.
export function importLocal(settings, kind, src, mode = 'copy') {
  if (!MODEL_KINDS[kind]) throw new Error('Unknown model kind');
  if (!fs.existsSync(src)) throw new Error('File not found');
  const dest = path.join(modelsRoot(settings), MODEL_KINDS[kind], path.basename(src));
  if (fs.existsSync(dest)) throw new Error('A model with that name already exists');
  if (mode === 'link') {
    try { fs.linkSync(src, dest); } catch { fs.symlinkSync(src, dest); }
  } else fs.copyFileSync(src, dest);
  return dest;
}

export function deleteModel(settings, kind, name) {
  const p = resolveModel(settings, kind, name);
  fs.rmSync(p);
  return true;
}

export const CATALOG = [
  { id: 'bk-sdm-tiny-q4', title: 'BK-SDM Tiny (SD 1.5 distilled), Q4_0', kind: 'checkpoints', repo: 'Sashkanik13/bk-sdm-tiny-text2img-gguf', file: 'model_q4_0.gguf', saveAs: 'bk-sdm-tiny-q4_0.gguf', sizeMB: 654, note: 'Smallest option. Runs on any CPU with 2 GB RAM. 512x512 only, rough quality.', license: 'CreativeML OpenRAIL-M' },
  { id: 'sd-turbo-q8', title: 'SD-Turbo, Q8_0 (1 to 4 steps)', kind: 'checkpoints', repo: 'Green-Sky/SD-Turbo-GGUF', file: 'sd_turbo-f16-q8_0.gguf', saveAs: 'sd_turbo-q8_0.gguf', sizeMB: 1930, note: 'Fast few-step model for CPUs. Use cfg 1, 1 to 4 steps.', license: 'Stability AI Community' },
  { id: 'sd15-q4', title: 'Stable Diffusion 1.5, Q4_0', kind: 'checkpoints', repo: 'second-state/stable-diffusion-v1-5-GGUF', file: 'stable-diffusion-v1-5-pruned-emaonly-Q4_0.gguf', saveAs: 'sd15-q4_0.gguf', sizeMB: 1494, note: 'General SD 1.5, LoRA and ControlNet compatible.', license: 'CreativeML OpenRAIL-M' },
  { id: 'sd15-inpaint-q4', title: 'SD 1.5 Inpainting, Q4_0', kind: 'checkpoints', repo: 'gpustack/stable-diffusion-v1-5-inpainting-GGUF', file: 'stable-diffusion-v1-5-inpainting-Q4_0.gguf', saveAs: 'sd15-inpaint-q4_0.gguf', sizeMB: 1666, note: 'Dedicated inpainting/outpainting checkpoint.', license: 'CreativeML OpenRAIL-M' },
  { id: 'sdxl-turbo-q4', title: 'SDXL Turbo, Q4_0', kind: 'checkpoints', repo: 'gpustack/stable-diffusion-xl-1.0-turbo-GGUF', file: 'stable-diffusion-xl-1.0-turbo-Q4_0.gguf', saveAs: 'sdxl-turbo-q4_0.gguf', sizeMB: 3757, note: 'SDXL quality in 1 to 4 steps. Needs ~6 GB RAM/VRAM.', license: 'Stability AI Community' },
  { id: 'sdxl-vae-fix', title: 'SDXL VAE fp16 fix', kind: 'vae', repo: 'madebyollin/sdxl-vae-fp16-fix', file: 'sdxl.vae.safetensors', saveAs: 'sdxl-vae-fp16-fix.safetensors', sizeMB: 319, note: 'Avoids black images with SDXL in fp16.', license: 'MIT' },
  { id: 'flux-schnell-q4', title: 'FLUX.1 schnell, Q4_0 (diffusion model only)', kind: 'checkpoints', repo: 'city96/FLUX.1-schnell-gguf', file: 'flux1-schnell-Q4_0.gguf', saveAs: 'flux1-schnell-Q4_0.gguf', sizeMB: 6457, note: 'Needs the three FLUX components below. ~8 GB RAM minimum. 4 steps, cfg 1.', license: 'Apache-2.0' },
  { id: 'flux-ae', title: 'FLUX VAE (ae.safetensors)', kind: 'vae', repo: 'black-forest-labs/FLUX.1-schnell', file: 'ae.safetensors', saveAs: 'flux-ae.safetensors', sizeMB: 320, note: 'Required by FLUX.', license: 'Apache-2.0' },
  { id: 'flux-clip-l', title: 'FLUX CLIP-L text encoder', kind: 'encoders', repo: 'comfyanonymous/flux_text_encoders', file: 'clip_l.safetensors', saveAs: 'clip_l.safetensors', sizeMB: 235, note: 'Required by FLUX.', license: 'MIT' },
  { id: 'flux-t5-fp8', title: 'FLUX T5-XXL text encoder (fp8)', kind: 'encoders', repo: 'comfyanonymous/flux_text_encoders', file: 't5xxl_fp8_e4m3fn.safetensors', saveAs: 't5xxl_fp8_e4m3fn.safetensors', sizeMB: 4667, note: 'Required by FLUX.', license: 'Apache-2.0' },
  { id: 'cn-canny', title: 'ControlNet 1.1 Canny (SD 1.5, fp16)', kind: 'controlnet', repo: 'comfyanonymous/ControlNet-v1-1_fp16_safetensors', file: 'control_v11p_sd15_canny_fp16.safetensors', saveAs: 'control_v11p_sd15_canny_fp16.safetensors', sizeMB: 689, note: 'Edge guidance. Feed it a Canny edge map.', license: 'CreativeML OpenRAIL-M' },
  { id: 'cn-openpose', title: 'ControlNet 1.1 OpenPose (SD 1.5, fp16)', kind: 'controlnet', repo: 'comfyanonymous/ControlNet-v1-1_fp16_safetensors', file: 'control_v11p_sd15_openpose_fp16.safetensors', saveAs: 'control_v11p_sd15_openpose_fp16.safetensors', sizeMB: 689, note: 'Pose guidance.', license: 'CreativeML OpenRAIL-M' },
  { id: 'esrgan-x4', title: 'Real-ESRGAN x4 upscaler', kind: 'upscalers', repo: 'ai-forever/Real-ESRGAN', file: 'RealESRGAN_x4.pth', saveAs: 'RealESRGAN_x4.pth', sizeMB: 64, note: '4x upscaling with sd.cpp or ComfyUI.', license: 'BSD-3-Clause' },
];
