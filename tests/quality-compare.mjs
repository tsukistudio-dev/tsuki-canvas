// Old defaults versus the new model-aware ones, through the app's own API and engine.
// Same prompt, same seed. Writes both PNGs and a timings JSON into TSUKI_OUT for the artifact.
// Usage: TSUKI_HOME=/tmp/x TSUKI_SD_BIN=/path/sd-cli node tests/quality-compare.mjs
import fs from 'node:fs';
import path from 'node:path';
import { listen } from '../core/server.js';
import { dirs } from '../core/paths.js';

const PROMPT = process.env.TSUKI_COMPARE_PROMPT || 'portrait of a young woman with long red hair standing in a rainy neon-lit city street at night, cinematic lighting, detailed skin, 85mm photo';
const SEED = 12345;
const OUT = process.env.TSUKI_OUT || path.join(dirs.data, 'compare');
fs.mkdirSync(OUT, { recursive: true });

const { port, server } = await listen({ port: 0 });
const B = `http://127.0.0.1:${port}/api`;
const call = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json(); if (!r.ok) throw new Error(`${p}: ${j.error}`); return j; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function catalogDownload(id) {
  const t0 = Date.now();
  const t = await call('POST', '/models/catalog', { id });
  let task;
  for (;;) { task = (await call('GET', '/tasks')).find((x) => x.id === t.id); if (task.status !== 'running') break; await sleep(3000); }
  if (task.status !== 'done') throw new Error(`download ${id} failed: ${task.error}`);
  console.log(`downloaded ${id} in ${((Date.now() - t0) / 1000).toFixed(0)}s -> ${task.result}`);
  return task.result;
}

async function generate(body, label) {
  const t0 = Date.now();
  const j = await call('POST', '/generate', body);
  let job;
  for (;;) { job = (await call('GET', '/jobs')).find((x) => x.id === j.id); if (['done', 'error', 'cancelled'].includes(job.status)) break; await sleep(3000); }
  const secs = Math.round((Date.now() - t0) / 1000);
  if (job.status !== 'done') throw new Error(`${label} failed: ${job.error}`);
  const rec = job.results[0];
  const src = path.join(dirs.history, rec.file);
  const dst = path.join(OUT, `${label}.png`);
  fs.copyFileSync(src, dst);
  console.log(`${label}: ${secs}s, ${body.width}x${body.height}, steps ${body.steps}, cfg ${body.cfg}, sampler ${body.sampler}, seed ${rec.seed}`);
  return { label, seconds: secs, width: body.width, height: body.height, steps: body.steps, cfg: body.cfg, sampler: body.sampler, model: body.model, negative: body.negative || '', seed: rec.seed, file: `${label}.png` };
}

const hw = await call('GET', '/hardware');
console.log('HARDWARE', JSON.stringify({ cpu: hw.cpu.model, threads: hw.cpu.threads, ramMB: hw.ramMB, gpus: hw.gpus, tier: hw.recommendation.tier }));

const runs = [];
// 1. What v0.2.3 actually produced: the rough CPU starter model with the generic 512/20/CFG 7 defaults and no negative prompt.
await catalogDownload('bk-sdm-tiny-q4');
runs.push(await generate({ mode: 'txt2img', model: 'bk-sdm-tiny-q4_0.gguf', prompt: PROMPT, negative: '', width: 512, height: 512, steps: 20, cfg: 7, sampler: 'euler_a', seed: SEED }, 'old-bk-sdm-tiny'));

// 2. The new default: SDXL, with the settings the app now fills in for that model.
await catalogDownload('sdxl-base-q8');
const sug = await call('GET', '/suggest?model=sdxl-base-1.0-Q8_0.gguf');
console.log('APP SUGGESTS', JSON.stringify(sug));
// The suggestion is clamped to this machine's comfortable size. On a 12 GB card that is 1024;
// this CPU runner is clamped lower, so the comparison is pinned to the real desktop default.
const SIZE = Number(process.env.TSUKI_COMPARE_SIZE || 1024);
const STEPS = Number(process.env.TSUKI_COMPARE_STEPS || sug.steps);
runs.push(await generate({ mode: 'txt2img', model: 'sdxl-base-1.0-Q8_0.gguf', prompt: PROMPT, negative: sug.negative, width: SIZE, height: SIZE, steps: STEPS, cfg: sug.cfg, sampler: sug.sampler, seed: SEED }, `new-sdxl-q8${SIZE !== 1024 ? '-s' + SIZE : ''}`));

const out = { prompt: PROMPT, seed: SEED, hw: { cpu: hw.cpu.model, threads: hw.cpu.threads, ramMB: hw.ramMB, gpus: hw.gpus, tier: hw.recommendation.tier }, suggestion: sug, runs };
fs.writeFileSync(path.join(OUT, 'timings.json'), JSON.stringify(out, null, 2));
console.log('RESULT', JSON.stringify(out.runs.map((r) => ({ label: r.label, seconds: r.seconds }))));
server.close();
process.exit(0);
