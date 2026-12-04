// Backend: stable-diffusion.cpp (sd-cli). Runs SD1.x/2.x, SDXL, SD3, FLUX from GGUF or safetensors,
// on CPU, CUDA, Vulkan or Metal builds. Each image is a separate process so seeds are exact and cancel is instant.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dirs } from '../paths.js';
import { resolveModel, modelsRoot, detectFamily } from '../models.js';
import { newId } from '../history.js';
import { writeTemp, randomSeed } from './util.js';

const EXE = process.platform === 'win32' ? 'sd-cli.exe' : 'sd-cli';

export function findBinary(settings) {
  const cands = [
    settings.sdcpp?.bin, process.env.TSUKI_SD_BIN,
    process.resourcesPath && path.join(process.resourcesPath, 'bin', EXE),
    path.join(dirs.bin, EXE),
    path.join(dirs.bin, 'sd', EXE),
  ].filter(Boolean);
  return cands.find((c) => fs.existsSync(c)) || '';
}

export const SAMPLERS = ['euler', 'euler_a', 'heun', 'dpm2', 'dpm++2s_a', 'dpm++2m', 'dpm++2mv2', 'ipndm', 'ipndm_v', 'lcm', 'ddim_trailing', 'tcd'];

export function buildArgs(req, settings, hw, paths) {
  const a = [];
  const flux = paths.family === 'flux';
  if (req.mode === 'upscale') {
    a.push('-M', 'upscale', '--upscale-model', paths.upscaler, '-i', paths.init, '-o', paths.out);
    if (req.upscaleRepeats > 1) a.push('--upscale-repeats', String(req.upscaleRepeats));
    return a;
  }
  if (flux || paths.diffusionOnly) a.push('--diffusion-model', paths.model); else a.push('-m', paths.model);
  if (paths.vae) a.push('--vae', paths.vae);
  if (paths.clip_l) a.push('--clip_l', paths.clip_l);
  if (paths.clip_g) a.push('--clip_g', paths.clip_g);
  if (paths.t5xxl) a.push('--t5xxl', paths.t5xxl);
  let prompt = req.prompt;
  for (const l of req.loras || []) prompt += ` <lora:${l.name.replace(/\.[^.]+$/, '').replace(/\//g, '_')}:${l.weight ?? 1}>`;
  a.push('-p', prompt);
  if (req.negative && !flux) a.push('-n', req.negative);
  a.push('--width', String(req.width), '--height', String(req.height));
  a.push('--steps', String(req.steps), '--cfg-scale', String(req.cfg), '-s', String(paths.seed));
  if (req.sampler) a.push('--sampling-method', req.sampler);
  if (req.scheduler) a.push('--scheduler', req.scheduler);
  if (req.clipSkip > 0) a.push('--clip-skip', String(req.clipSkip));
  if (paths.init) {
    a.push('-i', paths.init, '--strength', String(req.mode === 'inpaint' || req.mode === 'outpaint' ? (req.strength ?? 1) : (req.strength ?? 0.7)));
    if (paths.mask) a.push('--mask', paths.mask);
  }
  for (const r of paths.refs || []) a.push('-r', r);
  if (paths.control) a.push('--control-net', paths.control, '--control-image', paths.controlImage, '--control-strength', String(req.controlnet.strength ?? 0.9));
  if (paths.loraDir) a.push('--lora-model-dir', paths.loraDir);
  if (paths.embDir) a.push('--embd-dir', paths.embDir);
  const rec = hw?.recommendation;
  const low = settings.lowVram === 'on' || (settings.lowVram === 'auto' && rec && rec.tier !== 'high' && rec.tier !== 'mid');
  const flags = settings.lowVram === 'off' ? [] : (rec?.flags || []);
  if (low || settings.lowVram === 'auto') for (const f of flags) if (!a.includes(f)) a.push(f);
  if (settings.lowVram === 'on') for (const f of ['--offload-to-cpu', '--vae-tiling', '--clip-on-cpu']) if (!a.includes(f)) a.push(f);
  const threads = settings.sdcpp?.threads || hw?.cpu?.threads;
  if (threads) a.push('-t', String(threads));
  a.push('-o', paths.out);
  if (settings.sdcpp?.extraArgs) a.push(...settings.sdcpp.extraArgs.split(/\s+/).filter(Boolean));
  return a;
}

function runProcess(bin, args, { onProgress, signal, logFile }) {
  return new Promise((resolve, reject) => {
    const cwd = path.dirname(bin);
    const env = { ...process.env };
    if (process.platform === 'linux') env.LD_LIBRARY_PATH = `${cwd}:${env.LD_LIBRARY_PATH || ''}`;
    const p = spawn(bin, args, { cwd, env, windowsHide: true });
    let log = '';
    const feed = (d) => {
      const s = d.toString();
      if (logFile) { try { fs.appendFileSync(logFile, s); } catch { /* logging must never break generation */ } }
      log = (log + s).slice(-6000);
      // sd.cpp prints "|==>   | 3/20 - 1.52s/it" style progress
      const m = [...s.matchAll(/(\d+)\/(\d+)\s*-\s*([\d.]+)\s*(s\/it|it\/s)/g)].pop();
      if (m) onProgress?.(Number(m[1]) / Number(m[2]), s.trim().split('\n').pop());
    };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    p.on('error', (e) => reject(new Error(`Could not start sd-cli: ${e.message}`)));
    p.on('close', (code) => {
      if (signal?.aborted) return reject(new Error('Cancelled'));
      code === 0 ? resolve(log) : reject(new Error(`sd-cli exited with code ${code}. ${explain(log)}`));
    });
    signal?.addEventListener('abort', () => p.kill('SIGKILL'), { once: true });
  });
}

function explain(log) {
  const tail = log.split('\n').filter((l) => /error|fail|bad_alloc|unable|cannot|not found|Killed/i.test(l)).slice(-3).join(' | ');
  if (/bad_alloc|Killed|out of memory|alloc/i.test(log)) return `Out of memory. Use a smaller quantization, lower resolution, or enable Low VRAM mode. ${tail}`;
  return tail || log.slice(-300);
}

export async function generate(req, ctx) {
  const { settings, hw, signal, progress } = ctx;
  const bin = findBinary(settings);
  if (!bin) throw new Error('stable-diffusion.cpp is not installed. Open Settings > Backend and click "Install engine".');
  const results = [];
  const temps = [];
  try {
    const base = {};
    if (req.mode === 'upscale') {
      base.init = writeTemp(req.init); temps.push(base.init);
      base.upscaler = resolveModel(settings, 'upscalers', req.upscaleModel);
    } else {
      base.model = resolveModel(settings, 'checkpoints', req.model);
      base.family = req.family || detectFamily(base.model, fs.statSync(base.model).size);
      if (req.vae) base.vae = resolveModel(settings, 'vae', req.vae);
      for (const k of ['clip_l', 'clip_g', 't5xxl']) if (req.components?.[k]) base[k] = resolveModel(settings, 'encoders', req.components[k]);
      if (base.family === 'flux' && !(base.vae && base.clip_l && base.t5xxl)) throw new Error('FLUX needs a VAE, CLIP-L and T5-XXL file. Pick them under Advanced > FLUX components (Models tab has one-click downloads).');
      if (req.init) { base.init = writeTemp(req.init); temps.push(base.init); }
      if (req.mask) { base.mask = writeTemp(req.mask); temps.push(base.mask); }
      base.refs = (req.refs || []).map((r) => { const f = writeTemp(r); temps.push(f); return f; });
      if (req.controlnet?.model) {
        base.control = resolveModel(settings, 'controlnet', req.controlnet.model);
        base.controlImage = writeTemp(req.controlnet.image); temps.push(base.controlImage);
      }
      const root = modelsRoot(settings);
      if (req.loras?.length) base.loraDir = path.join(root, 'loras');
      base.embDir = path.join(root, 'embeddings');
    }
    const n = req.mode === 'upscale' ? 1 : req.batch;
    const seed0 = req.seed >= 0 ? req.seed : randomSeed();
    for (let i = 0; i < n; i++) {
      const seed = req.seed >= 0 ? req.seed + i : (seed0 + i) % 2 ** 32;
      const out = path.join(dirs.tmp, `${newId()}.png`); temps.push(out);
      fs.mkdirSync(dirs.tmp, { recursive: true });
      const args = buildArgs(req, settings, hw, { ...base, seed, out });
      const logFile = path.join(dirs.data, 'logs', `sdcpp-${Date.now()}-${path.basename(base.model || 'upscale').replace(/[^\w.-]/g, '_')}.log`);
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.writeFileSync(logFile, `# ${bin}\n# args: ${args.map((x) => (x.length > 120 ? x.slice(0, 120) + '...' : x)).join(' ')}\n`);
      await runProcess(bin, args, { signal, logFile, onProgress: (f, msg) => progress((i + f) / n, `Image ${i + 1}/${n}: ${msg}`) });
      if (!fs.existsSync(out)) throw new Error('sd-cli finished but wrote no image');
      results.push({ buffer: fs.readFileSync(out), seed, ext: 'png' });
      progress((i + 1) / n, `Image ${i + 1}/${n} done`);
    }
    return results;
  } finally {
    for (const t of temps) fs.rmSync(t, { force: true });
  }
}

export async function test(settings) {
  const bin = findBinary(settings);
  if (!bin) return { ok: false, message: 'Engine not installed' };
  return new Promise((resolve) => {
    const cwd = path.dirname(bin);
    const env = { ...process.env, LD_LIBRARY_PATH: `${cwd}:${process.env.LD_LIBRARY_PATH || ''}` };
    const p = spawn(bin, ['--version'], { cwd, env, windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    p.on('error', (e) => resolve({ ok: false, message: e.message }));
    p.on('close', (c) => resolve({ ok: c === 0, message: out.trim().split('\n').pop() || `exit ${c}`, bin }));
  });
}
