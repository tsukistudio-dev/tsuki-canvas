// Protocol-level tests. ComfyUI and A1111 are exercised against small in-process mock servers that
// implement the documented HTTP routes. They prove the request/response handling, NOT real ComfyUI behavior.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TSUKI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tsuki-'));
const { recommend } = await import('../core/hardware.js');
const { detectFamily } = await import('../core/models.js');
const { normalize, applyCharacter } = await import('../core/engine.js');
const { buildArgs } = await import('../core/providers/sdcpp.js');
const comfy = await import('../core/providers/comfyui.js');
const a1111 = await import('../core/providers/a1111.js');
const { DEFAULTS } = await import('../core/settings.js');
const { parseHfRef } = await import('../core/downloader.js');
const { pickAssets } = await import('../core/installer.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const URL1 = 'data:image/png;base64,' + PNG.toString('base64');
const progress = () => {};

test('hardware plans', () => {
  const cpu = recommend({ platform: 'linux', ramMB: 2000, gpus: [] });
  assert.equal(cpu.tier, 'cpu'); assert.ok(cpu.flags.includes('--vae-tiling'));
  const nv = recommend({ platform: 'win32', ramMB: 32000, gpus: [{ vendor: 'nvidia', vramMB: 4096 }] });
  assert.equal(nv.sdcppVariant, 'cuda12'); assert.equal(nv.tier, 'low'); assert.ok(nv.flags.includes('--offload-to-cpu'));
  const big = recommend({ platform: 'win32', ramMB: 32000, gpus: [{ vendor: 'nvidia', vramMB: 24000 }] });
  assert.equal(big.tier, 'high');
  assert.equal(recommend({ platform: 'win32', ramMB: 16000, gpus: [{ vendor: 'amd', vramMB: 8000 }] }).sdcppVariant, 'vulkan');
});

test('family detection reads safetensors headers', () => {
  const mk = (keys) => { const hd = Buffer.from(JSON.stringify(Object.fromEntries(keys.map((k) => (Array.isArray(k) ? [k[0], { dtype: 'F16', shape: k[1], data_offsets: [0, 2] }] : [k, { dtype: 'F16', shape: [1], data_offsets: [0, 2] }]))))); const l = Buffer.alloc(8); l.writeBigUInt64LE(BigInt(hd.length)); const f = path.join(process.env.TSUKI_HOME, `${Math.random()}.safetensors`); fs.writeFileSync(f, Buffer.concat([l, hd, Buffer.alloc(2)])); return f; };
  assert.equal(detectFamily(mk(['model.diffusion_model.input_blocks.0.0.weight', ['model.diffusion_model.input_blocks.1.1.transformer_blocks.0.attn2.to_k.weight', [320, 768]]]), 1), 'sd1');
  assert.equal(detectFamily(mk(['model.diffusion_model.input_blocks.0.0.weight', ['model.diffusion_model.input_blocks.4.1.transformer_blocks.0.attn2.to_k.weight', [640, 2048]], 'conditioner.embedders.1.model.x']), 1), 'sdxl');
  assert.equal(detectFamily(mk(['double_blocks.0.img_attn.qkv.weight', 'single_blocks.0.linear1.weight']), 1), 'flux');
});

test('request normalisation and validation', () => {
  const s = structuredClone(DEFAULTS);
  const r = normalize({ prompt: 'x', width: 515, height: 'abc', steps: 999, seed: -5, loras: [{ name: 'a', weight: 9 }] }, s);
  assert.equal(r.width % 8, 0); assert.equal(r.steps, 150); assert.equal(r.seed, -1); assert.equal(r.loras[0].weight, 3);
  assert.throws(() => normalize({ mode: 'img2img', prompt: 'x' }, s), /input image/);
  assert.throws(() => normalize({ mode: 'inpaint', prompt: 'x', init: 'a' }, s), /mask/);
  assert.throws(() => normalize({ mode: 'txt2img', prompt: '' }, s), /prompt/i);
  assert.equal(normalize({ mode: 'outpaint', prompt: 'x', init: 'a', mask: 'b' }, s).mode, 'inpaint');
});

test('character locks description, LoRA, seed and reference', () => {
  const ch = { prompt: 'Mira, silver hair, red scarf', negative: 'extra fingers', loras: [{ name: 'mira.safetensors', weight: 0.8 }], lockSeed: true, seed: 1234, model: 'm.gguf', useReference: true, referenceImage: URL1, referenceStrength: 0.7 };
  const r = applyCharacter({ mode: 'txt2img', prompt: 'in a cafe', seed: -1, loras: [] }, ch);
  assert.match(r.prompt, /^Mira.*in a cafe$/); assert.equal(r.seed, 1234); assert.equal(r.mode, 'img2img'); assert.equal(r.strength, 0.7); assert.equal(r.loras.length, 1);
});

test('sd.cpp arguments: txt2img, flux, inpaint, controlnet, low-vram', () => {
  const s = structuredClone(DEFAULTS);
  const hw = { cpu: { threads: 4 }, recommendation: recommend({ platform: 'linux', ramMB: 2000, gpus: [] }) };
  const base = { prompt: 'p', negative: 'n', width: 512, height: 512, steps: 20, cfg: 7, sampler: 'euler_a', loras: [{ name: 'sub/x.safetensors', weight: 0.5 }], mode: 'txt2img' };
  let a = buildArgs(base, s, hw, { model: '/m.gguf', seed: 5, out: '/o.png', loraDir: '/l' });
  assert.deepEqual(a.slice(0, 2), ['-m', '/m.gguf']); assert.ok(a.includes('<lora:sub_x:0.5>') === false); assert.ok(a.find((x) => x.includes('<lora:sub_x:0.5>')));
  assert.ok(a.includes('--vae-tiling')); assert.ok(a.includes('-t')); assert.equal(a[a.indexOf('-s') + 1], '5');
  a = buildArgs({ ...base, loras: [] }, s, hw, { model: '/f.gguf', family: 'flux', vae: '/ae', clip_l: '/cl', t5xxl: '/t5', seed: 1, out: '/o.png' });
  assert.ok(a.includes('--diffusion-model') && a.includes('--t5xxl') && a.includes('--clip_l') && !a.includes('-n'));
  a = buildArgs({ ...base, loras: [], mode: 'inpaint', strength: 1, controlnet: { strength: 0.8 } }, s, hw, { model: '/m', init: '/i.png', mask: '/m.png', control: '/c', controlImage: '/ci.png', seed: 1, out: '/o.png' });
  assert.ok(a.includes('--mask') && a.includes('--control-net') && a.includes('--control-image'));
  a = buildArgs({ mode: 'upscale', upscaleRepeats: 2 }, s, hw, { upscaler: '/u.pth', init: '/i.png', out: '/o.png' });
  assert.deepEqual(a.slice(0, 3), ['-M', 'upscale', '--upscale-model']);
});

test('workflow builder emits valid ComfyUI graphs', () => {
  const g = comfy.buildWorkflow({ mode: 'inpaint', model: 'm.safetensors', prompt: 'p', negative: 'n', width: 512, height: 512, steps: 20, cfg: 7, sampler: 'dpm++2m', scheduler: 'karras', loras: [{ name: 'l.safetensors', weight: 0.7 }], init: 'x', mask: 'y', controlnet: { model: 'c.safetensors', image: 'z', strength: 0.5 } }, 99, { init: 'a.png', mask: 'b.png', control: 'c.png' });
  const types = Object.values(g).map((n) => n.class_type);
  for (const t of ['CheckpointLoaderSimple', 'LoraLoader', 'ControlNetApplyAdvanced', 'SetLatentNoiseMask', 'KSampler', 'VAEDecode', 'SaveImage']) assert.ok(types.includes(t), t);
  const ks = Object.values(g).find((n) => n.class_type === 'KSampler').inputs;
  assert.equal(ks.sampler_name, 'dpmpp_2m'); assert.equal(ks.seed, 99);
  // every link target exists
  for (const n of Object.values(g)) for (const v of Object.values(n.inputs)) if (Array.isArray(v)) assert.ok(g[v[0]], 'dangling link ' + v);
});

function listen(handler) { return new Promise((r) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); }); }
const readAll = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });

test('ComfyUI provider against a mock server (upload, queue, poll, fetch)', async () => {
  const seen = { uploads: 0, prompt: null };
  const srv = await listen(async (req, res) => {
    if (req.url === '/upload/image') { await readAll(req); seen.uploads++; res.end(JSON.stringify({ name: `u${seen.uploads}.png`, subfolder: '' })); }
    else if (req.url === '/prompt') { seen.prompt = JSON.parse((await readAll(req)).toString()); res.end(JSON.stringify({ prompt_id: 'abc' })); }
    else if (req.url.startsWith('/history/abc')) res.end(JSON.stringify({ abc: { outputs: { 9: { images: [{ filename: 'o.png', subfolder: '', type: 'output' }] } }, status: { status_str: 'success' } } }));
    else if (req.url.startsWith('/view')) { res.setHeader('Content-Type', 'image/png'); res.end(PNG); }
    else if (req.url === '/system_stats') res.end(JSON.stringify({ system: { comfyui_version: 'mock' }, devices: [] }));
    else { res.statusCode = 404; res.end('{}'); }
  });
  const settings = { ...structuredClone(DEFAULTS), comfyui: { url: `http://127.0.0.1:${srv.address().port}`, authHeader: '' } };
  const out = await comfy.generate({ mode: 'inpaint', model: 'm', prompt: 'p', negative: '', width: 64, height: 64, steps: 2, cfg: 1, seed: 11, batch: 1, loras: [], init: URL1, mask: URL1 }, { settings, signal: undefined, progress });
  assert.equal(out.length, 1); assert.equal(out[0].seed, 11); assert.ok(out[0].buffer.equals(PNG)); assert.equal(seen.uploads, 2);
  assert.ok(Object.values(seen.prompt.prompt).some((n) => n.class_type === 'LoadImageMask'));
  assert.equal((await comfy.test(settings)).ok, true);
  srv.close();
});

test('A1111 provider against a mock server (txt2img, img2img, inpaint payloads)', async () => {
  const bodies = [];
  const srv = await listen(async (req, res) => { bodies.push([req.url, JSON.parse((await readAll(req)).toString() || '{}')]); res.end(JSON.stringify({ images: [PNG.toString('base64')] })); });
  const settings = { ...structuredClone(DEFAULTS), a1111: { url: `http://127.0.0.1:${srv.address().port}`, authHeader: 'Authorization: Basic xyz' } };
  const common = { model: 'ckpt', prompt: 'p', negative: 'n', width: 64, height: 64, steps: 2, cfg: 1, seed: 5, batch: 2, sampler: 'euler_a', loras: [{ name: 'l.safetensors', weight: 0.6 }] };
  const out = await a1111.generate({ ...common, mode: 'txt2img' }, { settings, progress });
  assert.equal(out.length, 2); assert.equal(bodies[0][0], '/sdapi/v1/txt2img'); assert.equal(bodies[1][1].seed, 6); assert.match(bodies[0][1].prompt, /<lora:l:0.6>/);
  await a1111.generate({ ...common, batch: 1, mode: 'inpaint', init: URL1, mask: URL1 }, { settings, progress });
  assert.equal(bodies[2][0], '/sdapi/v1/img2img'); assert.ok(bodies[2][1].mask && bodies[2][1].init_images.length === 1);
  srv.close();
});

test('Hugging Face reference parsing and engine asset selection', () => {
  assert.deepEqual(parseHfRef('https://huggingface.co/a/b/blob/main/x/y.gguf'), { repo: 'a/b', rev: 'main', file: 'x/y.gguf' });
  assert.equal(parseHfRef('city96/FLUX.1-schnell-gguf').repo, 'city96/FLUX.1-schnell-gguf');
  assert.throws(() => parseHfRef('nonsense'));
  const assets = ['sd-master-x-bin-win-cpu-x64.zip', 'sd-master-x-bin-win-cuda12-x64.zip', 'cudart-sd-bin-win-cu12-x64.zip', 'sd-master-x-bin-win-vulkan-x64.zip'].map((name) => ({ name }));
  assert.equal(pickAssets(assets, 'win32', 'cuda12').length, 2);
  assert.match(pickAssets(assets, 'win32', 'vulkan')[0].name, /vulkan/);
  assert.match(pickAssets(assets, 'win32', 'cpu')[0].name, /cpu/);
});
