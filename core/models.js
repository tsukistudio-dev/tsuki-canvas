import fs from 'node:fs';
import path from 'node:path';
import { dirs, MODEL_KINDS } from './paths.js';
import { inspectWithRules, readMeta } from './importer.js';
import { describe } from './inspect.js';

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
export function modelInfo(file, catalog, notes, ctx = {}) {
  const base = path.basename(file);
  const cat = catalog.find((c) => (c.saveAs || c.file) === base);
  const note = notes[base] || null;
  return {
    license: cat?.license || null, source: cat ? `huggingface.co/${cat.repo}` : null,
    metadata: safetensorsMeta(file), source2: readMeta()[base] || null,
    inspect: (() => { try { return describe(inspectWithRules(file, readMeta()[base]?.hints || []), ctx); } catch { return null; } })(),
    userNote: note, // { tags: [...], text } written by the user, shown as "declared by you"
    contentSupport: note?.tags?.length ? { status: 'declared by you', tags: note.tags } : { status: 'unknown', tags: [] },
  };
}

const FAMILY_ALIAS = { sd15: 'sd1', sdxl_refiner: 'sdxl' }; // names the UI and providers already use
export function detectFamily(file, size) {
  const name = path.basename(file).toLowerCase();
  try {
    const info = inspectWithRules(file);
    if (info.family) return FAMILY_ALIAS[info.family] || info.family;
  } catch { /* fall through to name hints */ }
  let family = 'unknown';
  if (/flux/.test(name)) family = 'flux';
  else if (/sdxl|xl[-_]|pony|illustrious|noob/.test(name)) family = 'sdxl';
  else if (/sd3/.test(name)) family = 'sd3';
  else if (/turbo|v1-5|sd15|sd1\.5|bk-sdm|sd_1|stable-diffusion-v1|inpaint/.test(name)) family = 'sd1';
  else if (size && size > 5e9 && name.endsWith('.gguf')) family = 'sdxl';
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

export function listModels(settings, notes = {}, ctx = {}) {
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
        family: ['checkpoints', 'loras', 'controlnet', 'ipadapter'].includes(key) ? detectFamily(p, st.size) : undefined,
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

// Which model a machine should get on its own, before the person has chosen anything.
// GPU class first: the small CPU models are what made first-run images look rough.
export function pickStarter(hw) {
  const vram = (hw?.gpus || []).filter((g) => g.vendor === 'nvidia' || g.vendor === 'amd').map((g) => g.vramMB || 0).sort((a, b) => b - a)[0] || 0;
  const tier = hw?.recommendation?.tier || 'cpu';
  const byId = (id) => CATALOG.find((c) => c.id === id);
  // Only a machine with no usable GPU gets the rough CPU model. A small card still gets SDXL, at 4 bits.
  if (tier === 'cpu') return byId('bk-sdm-tiny-q4');
  if (vram >= 10000) return byId('sdxl-base-fp16');
  if (vram >= 6000) return byId('sdxl-base-q8');
  return byId('sdxl-base-q4');
}

export const CATALOG = [
  // --- GPU class: real quality. Sizes are the actual files, licenses are the model pages' own.
  { id: 'sdxl-base-fp16', title: 'SDXL Base 1.0, fp16 (6.6 GB)', kind: 'checkpoints', repo: 'stabilityai/stable-diffusion-xl-base-1.0', file: 'sd_xl_base_1.0.safetensors', saveAs: 'sdxl-base-1.0-fp16.safetensors', sizeMB: 6617, minVramMB: 9000, quality: 'good', recommended: true, note: 'The real SDXL base model. 1024x1024, 30 steps, CFG 6. Needs about 8 GB VRAM free; 12 GB is comfortable.', license: 'CreativeML OpenRAIL++-M' },
  { id: 'sdxl-base-q8', title: 'SDXL Base 1.0, Q8_0 GGUF (4.8 GB)', kind: 'checkpoints', repo: 'gpustack/stable-diffusion-xl-base-1.0-GGUF', file: 'stable-diffusion-xl-base-1.0-Q8_0.gguf', saveAs: 'sdxl-base-1.0-Q8_0.gguf', sizeMB: 4807, minVramMB: 6000, quality: 'good', recommended: true, note: 'SDXL at 8-bit, visually very close to fp16 and 1.8 GB smaller. Good fit for 6 to 8 GB cards.', license: 'CreativeML OpenRAIL++-M' },
  { id: 'sdxl-base-q4', title: 'SDXL Base 1.0, Q4_0 GGUF (3.7 GB)', kind: 'checkpoints', repo: 'gpustack/stable-diffusion-xl-base-1.0-GGUF', file: 'stable-diffusion-xl-base-1.0-Q4_0.gguf', saveAs: 'sdxl-base-1.0-Q4_0.gguf', sizeMB: 3757, minVramMB: 4000, quality: 'ok', note: 'SDXL squeezed to 4-bit for small cards. Some quality loss versus fp16, still far ahead of SD 1.5.', license: 'CreativeML OpenRAIL++-M' },
  { id: 'realvis-xl-v4', title: 'RealVisXL V4.0, fp16 (photoreal SDXL, 6.6 GB)', kind: 'checkpoints', repo: 'SG161222/RealVisXL_V4.0', file: 'RealVisXL_V4.0.safetensors', saveAs: 'RealVisXL_V4.0.safetensors', sizeMB: 6617, minVramMB: 9000, quality: 'good', note: 'SDXL fine-tune that is much better than base at photoreal faces and skin. Same settings as SDXL.', license: 'CreativeML OpenRAIL++-M' },
  { id: 'bk-sdm-tiny-q4', title: 'BK-SDM Tiny (SD 1.5 distilled), Q4_0 - CPU only, rough', kind: 'checkpoints', repo: 'Sashkanik13/bk-sdm-tiny-text2img-gguf', file: 'model_q4_0.gguf', saveAs: 'bk-sdm-tiny-q4_0.gguf', sizeMB: 654, note: 'CPU fallback only. Runs on any CPU with 2 GB RAM, but the images are rough: this is not the model to judge the app by.', cpu: true, quality: 'basic', license: 'CreativeML OpenRAIL-M' },
  { id: 'sd-turbo-q8', title: 'SD-Turbo, Q8_0 (1 to 4 steps)', kind: 'checkpoints', repo: 'Green-Sky/SD-Turbo-GGUF', file: 'sd_turbo-f16-q8_0.gguf', saveAs: 'sd_turbo-q8_0.gguf', sizeMB: 1930, note: 'Fast few-step model for CPUs. Use cfg 1, 1 to 4 steps.', license: 'Stability AI Community' },
  { id: 'sd15-q4', title: 'Stable Diffusion 1.5, Q4_0 - older, CPU/LoRA testing', kind: 'checkpoints', repo: 'second-state/stable-diffusion-v1-5-GGUF', file: 'stable-diffusion-v1-5-pruned-emaonly-Q4_0.gguf', saveAs: 'sd15-q4_0.gguf', sizeMB: 1494, note: 'General SD 1.5, LoRA and ControlNet compatible.', license: 'CreativeML OpenRAIL-M' },
  { id: 'sd15-inpaint-q4', title: 'SD 1.5 Inpainting, Q4_0', kind: 'checkpoints', repo: 'gpustack/stable-diffusion-v1-5-inpainting-GGUF', file: 'stable-diffusion-v1-5-inpainting-Q4_0.gguf', saveAs: 'sd15-inpaint-q4_0.gguf', sizeMB: 1666, note: 'Dedicated inpainting/outpainting checkpoint.', license: 'CreativeML OpenRAIL-M' },
  { id: 'sdxl-turbo-q4', title: 'SDXL Turbo, Q4_0 (1 to 4 steps)', kind: 'checkpoints', repo: 'gpustack/stable-diffusion-xl-1.0-turbo-GGUF', file: 'stable-diffusion-xl-1.0-turbo-Q4_0.gguf', saveAs: 'sdxl-turbo-q4_0.gguf', sizeMB: 3757, note: 'SDXL quality in 1 to 4 steps. Needs ~6 GB RAM/VRAM.', license: 'Stability AI Community' },
  { id: 'sdxl-vae-fix', title: 'SDXL VAE fp16 fix', kind: 'vae', repo: 'madebyollin/sdxl-vae-fp16-fix', file: 'sdxl.vae.safetensors', saveAs: 'sdxl-vae-fp16-fix.safetensors', sizeMB: 319, note: 'Avoids black images with SDXL in fp16.', license: 'MIT' },
  { id: 'flux-schnell-q4', title: 'FLUX.1 schnell, Q4_0 (diffusion model only, 6.5 GB)', minVramMB: 12000, quality: 'good', kind: 'checkpoints', repo: 'city96/FLUX.1-schnell-gguf', file: 'flux1-schnell-Q4_0.gguf', saveAs: 'flux1-schnell-Q4_0.gguf', sizeMB: 6457, note: 'Needs the three FLUX components below. ~8 GB RAM minimum. 4 steps, cfg 1.', license: 'Apache-2.0' },
  { id: 'flux-schnell-q3', title: 'FLUX.1 schnell, Q3_K_S (4.9 GB, for 8 GB cards)', kind: 'checkpoints', repo: 'city96/FLUX.1-schnell-gguf', file: 'flux1-schnell-Q3_K_S.gguf', saveAs: 'flux1-schnell-Q3_K_S.gguf', sizeMB: 4971, minVramMB: 8000, quality: 'good', note: 'FLUX at 3-bit. Needs the three components below. 4 steps, CFG 1.', license: 'Apache-2.0' },
  { id: 'flux-ae', title: 'FLUX VAE (ae.safetensors)', kind: 'vae', repo: 'black-forest-labs/FLUX.1-schnell', file: 'ae.safetensors', saveAs: 'flux-ae.safetensors', sizeMB: 320, note: 'Required by FLUX.', license: 'Apache-2.0' },
  { id: 'flux-clip-l', title: 'FLUX CLIP-L text encoder', kind: 'encoders', repo: 'comfyanonymous/flux_text_encoders', file: 'clip_l.safetensors', saveAs: 'clip_l.safetensors', sizeMB: 235, note: 'Required by FLUX.', license: 'MIT' },
  { id: 'flux-t5-fp8', title: 'FLUX T5-XXL text encoder (fp8)', kind: 'encoders', repo: 'comfyanonymous/flux_text_encoders', file: 't5xxl_fp8_e4m3fn.safetensors', saveAs: 't5xxl_fp8_e4m3fn.safetensors', sizeMB: 4667, note: 'Required by FLUX.', license: 'Apache-2.0' },
  { id: 'cn-canny', title: 'ControlNet 1.1 Canny (SD 1.5, fp16)', kind: 'controlnet', repo: 'comfyanonymous/ControlNet-v1-1_fp16_safetensors', file: 'control_v11p_sd15_canny_fp16.safetensors', saveAs: 'control_v11p_sd15_canny_fp16.safetensors', sizeMB: 689, note: 'Edge guidance. Feed it a Canny edge map.', license: 'CreativeML OpenRAIL-M' },
  { id: 'cn-openpose', title: 'ControlNet 1.1 OpenPose (SD 1.5, fp16)', kind: 'controlnet', repo: 'comfyanonymous/ControlNet-v1-1_fp16_safetensors', file: 'control_v11p_sd15_openpose_fp16.safetensors', saveAs: 'control_v11p_sd15_openpose_fp16.safetensors', sizeMB: 689, note: 'Pose guidance.', license: 'CreativeML OpenRAIL-M' },
  { id: 'esrgan-x4', title: 'Real-ESRGAN x4 upscaler', kind: 'upscalers', repo: 'ai-forever/Real-ESRGAN', file: 'RealESRGAN_x4.pth', saveAs: 'RealESRGAN_x4.pth', sizeMB: 64, note: '4x upscaling with sd.cpp or ComfyUI.', license: 'BSD-3-Clause' },
];
