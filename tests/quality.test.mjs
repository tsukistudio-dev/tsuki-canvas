// Quality presets and the first-run model picker. These decide whether the first image a person
// generates looks good, so they are tested like any other behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestFor, inferFamily, FAMILY_PRESETS, NEGATIVE_SDXL } from '../core/quality.js';
import { pickStarter, CATALOG } from '../core/models.js';

const gpu = (vramMB) => ({ recommendation: { tier: vramMB >= 12000 ? 'high' : vramMB >= 6000 ? 'mid' : 'low', maxSide: vramMB >= 12000 ? 1536 : vramMB >= 6000 ? 1024 : 768 }, gpus: [{ vendor: 'nvidia', vramMB }] });

test('SDXL gets real settings, not 512/20/empty negative', () => {
  const s = suggestFor({ family: 'sdxl', name: 'sdxl-base-1.0-fp16.safetensors', hw: gpu(12288) });
  assert.equal(s.width, 1024); assert.equal(s.height, 1024);
  assert.equal(s.steps, 30); assert.equal(s.cfg, 6); assert.equal(s.sampler, 'dpm++2m');
  assert.equal(s.negative, NEGATIVE_SDXL);
  assert.match(s.why, /SDXL/);
});

test('FLUX schnell keeps 4 steps, CFG 1 and no negative prompt', () => {
  const s = suggestFor({ family: 'flux', name: 'flux1-schnell-Q4_0.gguf', hw: gpu(12288) });
  assert.equal(s.steps, 4); assert.equal(s.cfg, 1); assert.equal(s.negative, '');
});

test('turbo and LCM models are not run for 30 steps', () => {
  const t = suggestFor({ family: 'sdxl', name: 'sdxl-turbo-q4_0.gguf', hw: gpu(8192) });
  assert.equal(t.steps, 6); assert.equal(t.cfg, 1.5);
  const l = suggestFor({ family: 'sd1', name: 'sd15-lcm.safetensors', hw: gpu(8192) });
  assert.equal(l.steps, 6);
});

test('a weak machine gets a smaller size, and is told why', () => {
  const s = suggestFor({ family: 'sdxl', name: 'x.safetensors', hw: { recommendation: { tier: 'cpu', maxSide: 512 } } });
  assert.equal(s.width, 512); assert.match(s.why, /512px/);
  assert.match(s.why, /CPU/);
});

test('every catalog entry is usable by the downloader and the setup flow', () => {
  const ids = new Set();
  for (const c of CATALOG) {
    assert.ok(c.id && !ids.has(c.id), `unique id: ${c.id}`);
    ids.add(c.id);
    assert.ok(c.title && c.kind && c.repo && c.file && c.saveAs, `fields for ${c.id}`);
    assert.ok(c.sizeMB > 0, `size for ${c.id}`);
    assert.ok(c.license, `license for ${c.id}`);
  }
});

test('the starter picker matches the graphics card', () => {
  assert.equal(pickStarter({ recommendation: { tier: 'cpu' }, gpus: [] }).id, 'bk-sdm-tiny-q4');
  assert.equal(pickStarter(gpu(12288)).id, 'sdxl-base-fp16');
  assert.equal(pickStarter(gpu(8192)).id, 'sdxl-base-q8');
  assert.equal(pickStarter(gpu(4096)).id, 'sdxl-base-q4');
  // No model picked for a card must ever be the rough CPU one.
  assert.ok(!pickStarter(gpu(6144)).cpu);
});

test('an undetected SDXL file still gets the SDXL preset (regression: the GGUF came back as unknown)', () => {
  const s = suggestFor({ family: 'unknown', name: 'sdxl-base-1.0-Q8_0.gguf', hw: gpu(12288) });
  assert.equal(s.family, 'sdxl');
  assert.equal(s.width, 1024); assert.equal(s.steps, 30); assert.equal(s.cfg, 6); assert.equal(s.sampler, 'dpm++2m');
  const f = suggestFor({ family: '', name: 'flux1-schnell-Q4_0.gguf', hw: gpu(12288) });
  assert.equal(f.family, 'flux'); assert.equal(f.steps, 4);
  const t = suggestFor({ family: null, name: 'sdxl-turbo-q4_0.gguf', hw: gpu(8192) });
  assert.equal(t.family, 'sdxl'); assert.equal(t.steps, 6);
  assert.equal(inferFamily('sd2', 'x'), 'sd2');
  assert.equal(inferFamily('nonsense', 'bk-sdm-tiny-q4_0.gguf'), 'sd1');
  assert.equal(inferFamily('nonsense', 'unlabelled.safetensors'), 'unknown');
});
