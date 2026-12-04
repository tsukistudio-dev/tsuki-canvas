// Detection check against REAL published model files. Only the headers are fetched (HTTP Range), no weights.
// Usage: node tests/detect-remote.mjs  -> prints a table and exits non-zero if an expectation is wrong.
import { readHeaderFromUrl, classify } from '../core/inspect.js';
const hf = (repo, file) => `https://huggingface.co/${repo}/resolve/main/${file}`;
const CASES = [
  ['SD 1.5 checkpoint', hf('stable-diffusion-v1-5/stable-diffusion-v1-5', 'v1-5-pruned-emaonly.safetensors'), { kind: 'checkpoints', family: 'sd15' }],
  ['SDXL base checkpoint', hf('stabilityai/stable-diffusion-xl-base-1.0', 'sd_xl_base_1.0.safetensors'), { kind: 'checkpoints', family: 'sdxl' }],
  ['SDXL Turbo (fp16)', hf('stabilityai/sdxl-turbo', 'sd_xl_turbo_1.0_fp16.safetensors'), { kind: 'checkpoints', family: 'sdxl', lineage: 'turbo' }],
  ['Illustrious XL', hf('OnomaAIResearch/Illustrious-xl-early-release-v0', 'Illustrious-XL-v0.1.safetensors'), { kind: 'checkpoints', family: 'sdxl', lineage: 'illustrious' }],
  ['NoobAI-XL', hf('Laxhar/noobai-XL-1.1', 'NoobAI-XL-v1.1.safetensors'), { kind: 'checkpoints', family: 'sdxl', lineage: 'noobai' }],
  ['Pony-lineage SDXL (Pony V6 XL mirror)', hf('LyliaEngine/Pony_Diffusion_V6_XL', 'ponyDiffusionV6XL_v6StartWithThisOne.safetensors'), { kind: 'checkpoints', family: 'sdxl', lineage: 'pony' }],
  ['FLUX.1 schnell (diffusion model)', hf('Comfy-Org/flux1-schnell', 'flux1-schnell.safetensors'), { kind: 'checkpoints', family: 'flux' }],
  ['FLUX.1 dev fp8 (all-in-one)', hf('Comfy-Org/flux1-dev', 'flux1-dev-fp8.safetensors'), { kind: 'checkpoints', family: 'flux' }],
  ['FLUX.1 schnell GGUF Q2_K', hf('leejet/FLUX.1-schnell-gguf', 'flux1-schnell-q2_k.gguf'), { kind: 'checkpoints', family: 'flux', fmt: 'gguf' }],
  ['SDXL Turbo GGUF Q8_0', hf('OlegSkutte/sdxl-turbo-GGUF', 'sd_xl_turbo_1.0.q8_0.gguf'), { kind: 'checkpoints', family: 'sdxl', fmt: 'gguf' }],
  ['LCM LoRA (SD 1.5)', hf('latent-consistency/lcm-lora-sdv1-5', 'pytorch_lora_weights.safetensors'), { kind: 'loras', family: 'sd15' }],
  ['LCM LoRA (SDXL)', hf('latent-consistency/lcm-lora-sdxl', 'pytorch_lora_weights.safetensors'), { kind: 'loras', family: 'sdxl' }],
  ['SD VAE ft-mse', hf('stabilityai/sd-vae-ft-mse', 'diffusion_pytorch_model.safetensors'), { kind: 'vae' }],
  ['FLUX VAE (ae)', hf('Comfy-Org/z_image_turbo', 'split_files/vae/ae.safetensors'), { kind: 'vae', family: 'flux' }],
  ['ControlNet SD1.5 canny', hf('comfyanonymous/ControlNet-v1-1_fp16_safetensors', 'control_v11p_sd15_canny_fp16.safetensors'), { kind: 'controlnet', family: 'sd15' }],
  ['ControlNet SDXL canny (diffusers)', hf('diffusers/controlnet-canny-sdxl-1.0', 'diffusion_pytorch_model.safetensors'), { kind: 'controlnet', family: 'sdxl' }],
  ['IP-Adapter SD1.5', hf('h94/IP-Adapter', 'models/ip-adapter_sd15.safetensors'), { kind: 'ipadapter', family: 'sd15' }],
  ['IP-Adapter SDXL', hf('h94/IP-Adapter', 'sdxl_models/ip-adapter_sdxl.safetensors'), { kind: 'ipadapter', family: 'sdxl' }],
  ['CLIP-L text encoder', hf('comfyanonymous/flux_text_encoders', 'clip_l.safetensors'), { kind: 'encoders' }],
  ['T5-XXL text encoder', hf('comfyanonymous/flux_text_encoders', 't5xxl_fp8_e4m3fn.safetensors'), { kind: 'encoders' }],
  ['Textual inversion embedding', hf('embed/EasyNegative', 'EasyNegative.safetensors'), { kind: 'embeddings' }],
];
let bad = 0;
for (const [name, url, want] of CASES) {
  try {
    const p = await readHeaderFromUrl(url);
    const fn = decodeURIComponent(url.split('/').pop());
    const r = classify(p, { filename: fn, hints: [url] });
    const good = r.kind === want.kind && (want.family === undefined || r.family === want.family) && (!want.lineage || r.lineage?.tags.includes(want.lineage)) && (!want.fmt || r.format === want.fmt);
    if (!good) bad++;
    console.log(`${good ? 'OK  ' : 'BAD '} ${name.padEnd(38)} -> kind=${r.kind} family=${r.family} ${r.lineage ? 'lineage=' + r.lineage.tags : ''} fmt=${r.format} dtype=${r.dtype} tensors=${r.tensorCount} ${JSON.stringify(r.details).slice(0, 110)}`);
  } catch (e) { bad++; console.log(`ERR  ${name.padEnd(38)} ${e.message}`); }
}
console.log(bad ? `${bad} case(s) did not match` : 'all cases matched');
process.exit(bad ? 1 : 0);
