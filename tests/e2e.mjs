// End-to-end test with a REAL model and the REAL engine: no mocks.
// Usage: TSUKI_HOME=/tmp/x TSUKI_SD_BIN=/path/sd-cli node tests/e2e.mjs [--full]
import fs from 'node:fs';
import { listen } from '../core/server.js';

const full = process.argv.includes('--full');
const { port, server } = await listen({ port: 0 });
const B = `http://127.0.0.1:${port}/api`;
const call = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json(); if (!r.ok) throw new Error(`${p}: ${j.error}`); return j; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, cond, info = '') => { results.push([name, !!cond, info]); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}  ${info}`); };
async function waitJob(id, label) {
  const t0 = Date.now();
  for (;;) {
    const j = (await call('GET', '/jobs')).find((x) => x.id === id);
    if (j.status === 'done' || j.status === 'error' || j.status === 'cancelled') return j;
    if (Date.now() - t0 > 40 * 60e3) throw new Error('timeout ' + label);
    await sleep(2000);
  }
}
async function waitTask(id) { for (;;) { const t = (await call('GET', '/tasks')).find((x) => x.id === id); if (t.status !== 'running') return t; await sleep(1500); } }
const pngInfo = (buf) => ({ sig: buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });
const dataUrl = (buf) => 'data:image/png;base64,' + buf.toString('base64');

try {
  const st = await call('GET', '/status');
  ok('engine binary found and runs', st.engine.ok, st.engine.message);
  const hw = await call('GET', '/hardware');
  ok('hardware detected', hw.cpu.threads > 0 && hw.ramMB > 0, `${hw.cpu.threads} threads, ${hw.ramMB} MB RAM, gpus=${hw.gpus.length}, tier=${hw.recommendation.tier}`);

  let models = await call('GET', '/models');
  if (!models.checkpoints.length) {
    const t = await call('POST', '/models/catalog', { id: 'bk-sdm-tiny-q4' });
    const done = await waitTask(t.id);
    ok('model download from Hugging Face', done.status === 'done', done.error || '');
    models = await call('GET', '/models');
  }
  const model = models.checkpoints[0];
  ok('model listed with family detection', !!model, `${model?.name} family=${model?.family} ${model?.sizeMB}MB`);

  const base = { model: model.name, width: 256, height: 256, steps: 8, cfg: 7, sampler: 'euler_a' };
  // 1. txt2img
  let j = await waitJob((await call('POST', '/generate', { ...base, mode: 'txt2img', prompt: 'a red apple on a wooden table, photo', negative: 'blurry', seed: 42 })).id, 'txt2img');
  ok('text-to-image', j.status === 'done' && j.results.length === 1, j.error || `${j.message}`);
  const a = fs.readFileSync(`${process.env.TSUKI_HOME}/history/${j.results[0].file}`);
  const ai = pngInfo(a);
  ok('output is a valid 256x256 PNG', ai.sig && ai.w === 256 && ai.h === 256, `${a.length} bytes`);
  // 2. same seed reproducible
  j = await waitJob((await call('POST', '/generate', { ...base, mode: 'txt2img', prompt: 'a red apple on a wooden table, photo', negative: 'blurry', seed: 42 })).id, 'repro');
  const a2 = fs.readFileSync(`${process.env.TSUKI_HOME}/history/${j.results[0].file}`);
  ok('seed 42 reproduces identical image', Buffer.compare(a, a2) === 0);
  // 3. batch + seed increments
  j = await waitJob((await call('POST', '/generate', { ...base, mode: 'txt2img', prompt: 'a blue cube', seed: 100, batch: 2, steps: 4 })).id, 'batch');
  ok('batch of 2 with seeds 100,101', j.status === 'done' && j.results.map((r) => r.seed).join() === '100,101', j.error || '');
  // 4. img2img
  j = await waitJob((await call('POST', '/generate', { ...base, mode: 'img2img', prompt: 'a green apple, oil painting', init: dataUrl(a), strength: 0.6, seed: 7 })).id, 'img2img');
  ok('image-to-image', j.status === 'done', j.error || '');
  // 5. inpaint (mask: white square in the middle)
  const maskPng = (() => { const w = 256; const raw = Buffer.alloc((w * 3 + 1) * w); for (let y = 0; y < w; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const v = x > 64 && x < 192 && y > 64 && y < 192 ? 255 : 0; raw.fill(v, y * (w * 3 + 1) + 1 + x * 3, y * (w * 3 + 1) + 4 + x * 3); } } return encodePng(w, w, raw); })();
  j = await waitJob((await call('POST', '/generate', { ...base, mode: 'inpaint', prompt: 'a golden coin', init: dataUrl(a), mask: dataUrl(maskPng), strength: 1, seed: 9 })).id, 'inpaint');
  ok('inpainting with mask', j.status === 'done', j.error || '');
  // 6. history + settings in record
  const hist = await call('GET', '/history');
  ok('history keeps parameters', hist.length >= 5 && hist.some((r) => r.seed === 42 && r.prompt.includes('apple') && r.model === model.name), `${hist.length} records`);
  // 7. cancel
  const cj = await call('POST', '/generate', { ...base, mode: 'txt2img', prompt: 'cancel me', steps: 40, seed: 1 });
  await sleep(1500); await call('POST', '/jobs/cancel', { id: cj.id });
  j = await waitJob(cj.id, 'cancel');
  ok('cancel stops a running job', j.status === 'cancelled');
  // 8. error path: missing model reports a clear message
  j = await waitJob((await call('POST', '/generate', { ...base, model: 'nope.gguf', prompt: 'x' })).id, 'err');
  ok('missing model gives a clear error', j.status === 'error' && /not found/i.test(j.error), j.error);
  if (full) {
    // 9. upscale
    const t = await call('POST', '/models/catalog', { id: 'esrgan-x4' });
    const dt = await waitTask(t.id);
    ok('upscaler download', dt.status === 'done', dt.error || '');
    const m2 = await call('GET', '/models');
    j = await waitJob((await call('POST', '/generate', { mode: 'upscale', init: dataUrl(a), upscaleModel: m2.upscalers[0].name })).id, 'upscale');
    const ub = j.status === 'done' ? fs.readFileSync(`${process.env.TSUKI_HOME}/history/${j.results[0].file}`) : null;
    const ui = ub && pngInfo(ub);
    ok('4x upscale 256 -> 1024', ui && ui.w === 1024, j.error || '');
  }
} catch (e) { ok('test run completed without exception', false, e.stack); }
server.close();
const failed = results.filter((r) => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

// minimal PNG encoder (RGB 8-bit) so the test needs no image library
import zlib from 'node:zlib';
function crc32(buf) { let c, crc = ~0; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; }
function encodePng(w, h, raw) {
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
