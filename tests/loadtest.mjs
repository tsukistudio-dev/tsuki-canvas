// Real load + generation test for one architecture case, through the app's own API (import, detection, generation).
// Usage: TSUKI_HOME=/tmp/x TSUKI_SD_BIN=/path/sd-cli node tests/loadtest.mjs <case>
// Cases: sd15 (checkpoint + LoRA + ControlNet + embedding), sdxl-turbo-gguf, flux-schnell-gguf, illustrious, noobai, pony
import fs from 'node:fs';
import zlib from 'node:zlib';
import { listen } from '../core/server.js';

const which = process.argv[2];
const { port, server } = await listen({ port: 0 });
const B = `http://127.0.0.1:${port}/api`;
const call = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json(); if (!r.ok) throw new Error(`${p}: ${j.error}`); return j; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, cond, info = '') => { results.push([name, !!cond, info]); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}  ${info}`); };

async function fetchModel(repo, file, kind, expectKind) {
  const t0 = Date.now();
  const t = await call('POST', '/models/hf', { repo, file, kind });
  let task; for (;;) { task = (await call('GET', '/tasks')).find((x) => x.id === t.id); if (task.status !== 'running') break; await sleep(3000); }
  ok(`import ${file}`, task.status === 'done' && (!expectKind || task.result?.kind === expectKind), task.error || `${((Date.now() - t0) / 1000).toFixed(0)}s, stored as ${task.result?.kind}, detected ${task.result?.info?.family || task.result?.info?.kind}`);
  if (task.status !== 'done') throw new Error('download failed: ' + task.error);
  return task.result;
}
async function gen(body, label) {
  const t0 = Date.now();
  const j = await call('POST', '/generate', body);
  let job; for (;;) { job = (await call('GET', '/jobs')).find((x) => x.id === j.id); if (['done', 'error', 'cancelled'].includes(job.status)) break; await sleep(3000); }
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  ok(`generate: ${label}`, job.status === 'done' && job.results?.length === 1, job.error || `${secs}s`);
  if (job.status !== 'done') return null;
  const f = `${process.env.TSUKI_HOME}/history/${job.results[0].file}`;
  const buf = fs.readFileSync(f);
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  ok(`valid PNG ${body.width}x${body.height}: ${label}`, buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && w === body.width && h === body.height, `${buf.length} bytes`);
  // not a blank image: decode and look at pixel spread
  try {
    const idat = []; let o = 8; while (o < buf.length) { const len = buf.readUInt32BE(o); const type = buf.toString('ascii', o + 4, o + 8); if (type === 'IDAT') idat.push(buf.subarray(o + 8, o + 8 + len)); o += 12 + len; }
    const raw = zlib.inflateSync(Buffer.concat(idat)); let n = 0, s = 0, s2 = 0; for (let i = 1; i < raw.length; i += 997) { n++; s += raw[i]; s2 += raw[i] * raw[i]; }
    const sd = Math.sqrt(s2 / n - (s / n) ** 2);
    ok(`image is not blank or uniform: ${label}`, sd > 15, `pixel std dev ${sd.toFixed(0)} (check the image by eye too)`);
  } catch (e) { ok(`decode ${label}`, false, e.message); }
  return buf;
}
const showLogs = () => { const d = `${process.env.TSUKI_HOME}/logs`; if (!fs.existsSync(d)) return; for (const n of fs.readdirSync(d)) { const t = fs.readFileSync(`${d}/${n}`, 'utf8').split('\n'); console.log(`\n--- model-loading log ${n} (first 25 / last 8 lines) ---`); console.log(t.slice(0, 25).join('\n')); console.log('...'); console.log(t.slice(-8).join('\n')); } };

try {
  const st = await call('GET', '/status'); ok('engine runs', st.engine.ok, st.engine.message);
  const hw = await call('GET', '/hardware'); console.log('HARDWARE', JSON.stringify({ cpu: hw.cpu, ramMB: hw.ramMB, gpus: hw.gpus, rec: hw.recommendation.tier }));
  const base = { mode: 'txt2img', negative: '', seed: 11 };
  if (which === 'sd15') {
    const ck = await fetchModel('stable-diffusion-v1-5/stable-diffusion-v1-5', 'v1-5-pruned-emaonly.safetensors', 'auto', 'checkpoints');
    ok('SD 1.5 detected from tensors', ck.info.family === 'sd15', `${ck.info.family}, ${ck.info.details.components}`);
    const lo = await fetchModel('latent-consistency/lcm-lora-sdv1-5', 'pytorch_lora_weights.safetensors', 'auto', 'loras');
    ok('LCM-LoRA detected as SD1.5 LoRA', lo.info.family === 'sd15' && lo.info.details.rank === 64, `rank ${lo.info.details.rank}`);
    const cn = await fetchModel('comfyanonymous/ControlNet-v1-1_fp16_safetensors', 'control_v11p_sd15_canny_fp16.safetensors', 'auto', 'controlnet');
    const em = await fetchModel('embed/EasyNegative', 'EasyNegative.safetensors', 'auto', 'embeddings');
    const m = (await call('GET', '/models')).checkpoints[0];
    const a = { ...base, model: m.name, width: 384, height: 384 };
    await gen({ ...a, prompt: 'a red apple on a table, photo', steps: 12, cfg: 7, sampler: 'euler_a' }, 'SD1.5 plain');
    await gen({ ...a, prompt: 'a red apple on a table, photo', steps: 4, cfg: 1.5, sampler: 'lcm', loras: [{ name: lo.name, weight: 1 }] }, 'SD1.5 + LCM-LoRA (4 steps)');
    await gen({ ...a, prompt: 'a red apple on a table, photo', negative: 'EasyNegative', steps: 10, cfg: 7, sampler: 'euler_a' }, 'SD1.5 + embedding');
    // canny-style control image: white ring on black
    const n = 384, rows = []; for (let y = 0; y < n; y++) { const row = Buffer.alloc(1 + n * 3); for (let x = 0; x < n; x++) { const r = Math.hypot(x - n / 2, y - n / 2); const v = r > 110 && r < 118 ? 255 : 0; row.fill(v, 1 + x * 3, 4 + x * 3); } rows.push(row); }
    const crc = (b) => { let c, t = []; for (let i = 0; i < 256; i++) { c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } let r = 0xffffffff; for (const x of b) r = t[(r ^ x) & 255] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0; };
    const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(n, 0); ihdr.writeUInt32BE(n, 4); ihdr[8] = 8; ihdr[9] = 2;
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
    await gen({ ...a, prompt: 'a glowing ring, studio photo', steps: 12, cfg: 7, sampler: 'euler_a', controlnet: { model: cn.name, image: 'data:image/png;base64,' + png.toString('base64'), strength: 0.9 } }, 'SD1.5 + ControlNet canny');
    // wrong-base guard: an SD1.5 LoRA on an SDXL-class checkpoint must be refused (needs sdxl file, so only checked when present)
  } else if (which === 'sdxl-turbo-gguf') {
    const ck = await fetchModel('OlegSkutte/sdxl-turbo-GGUF', 'sd_xl_turbo_1.0.q8_0.gguf', 'auto', 'checkpoints');
    ok('SDXL detected from GGUF tensors', ck.info.family === 'sdxl' && ck.info.format === 'gguf', `${ck.info.family}, ${ck.info.gguf?.quantization}, lineage ${ck.info.lineage?.tags}`);
    await gen({ ...base, model: ck.name, prompt: 'a red apple on a wooden table, photo', width: 512, height: 512, steps: 3, cfg: 1, sampler: 'euler_a' }, 'SDXL-Turbo GGUF Q8_0');
  } else if (which === 'flux-schnell-gguf') {
    const ck = await fetchModel('leejet/FLUX.1-schnell-gguf', 'flux1-schnell-q2_k.gguf', 'auto', 'checkpoints');
    ok('FLUX detected from GGUF tensors', ck.info.family === 'flux', ck.info.details.variant);
    const cl = await fetchModel('comfyanonymous/flux_text_encoders', 'clip_l.safetensors', 'auto', 'encoders');
    const t5 = await fetchModel('city96/t5-v1_1-xxl-encoder-gguf', 't5-v1_1-xxl-encoder-Q3_K_S.gguf', 'encoders');
    const ae = await fetchModel('Comfy-Org/z_image_turbo', 'split_files/vae/ae.safetensors', 'auto', 'vae');
    ok('FLUX VAE detected as 16-channel', ae.info.family === 'flux');
    await gen({ ...base, model: ck.name, vae: ae.name, components: { clip_l: cl.name, t5xxl: t5.name }, prompt: 'a red apple on a wooden table, photo', width: 256, height: 256, steps: 4, cfg: 1, sampler: 'euler' }, 'FLUX.1 schnell Q2_K');
  } else if (['illustrious', 'noobai', 'pony'].includes(which)) {
    const src = { illustrious: ['OnomaAIResearch/Illustrious-xl-early-release-v0', 'Illustrious-XL-v0.1.safetensors'], noobai: ['Laxhar/noobai-XL-1.1', 'NoobAI-XL-v1.1.safetensors'], pony: ['LyliaEngine/Pony_Diffusion_V6_XL', 'ponyDiffusionV6XL_v6StartWithThisOne.safetensors'] }[which];
    const ck = await fetchModel(src[0], src[1], 'auto', 'checkpoints');
    ok(`${which} file detected as SDXL architecture`, ck.info.family === 'sdxl', `lineage ${JSON.stringify(ck.info.lineage?.tags)} (from the file name, not tensors)`);
    const tag = which === 'pony' ? 'score_9, score_8_up, ' : '';
    await gen({ ...base, model: ck.name, prompt: `${tag}${which === 'pony' ? 'a landscape with mountains and a lake, sunrise, detailed' : 'masterpiece, best quality, scenery, mountain, lake, sunrise, clouds, no humans'}`, negative: which === 'pony' ? '' : 'lowres, worst quality, bad anatomy, text', width: 512, height: 512, steps: which === 'pony' ? 8 : 20, cfg: which === 'pony' ? 5 : 6, sampler: 'euler_a', clipSkip: 2 }, `${which} SDXL fp16/bf16 safetensors`);
  } else throw new Error('unknown case ' + which);
} catch (e) { ok('case completed without exception', false, e.stack); }
showLogs();
server.close();
const failed = results.filter((r) => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} checks passed for ${which}`);
// green only when checks actually ran and all of them passed
process.exit(results.length > 0 && failed.length === 0 ? 0 : 1);
