// Universal importer tests: detection from tensor structure, GGUF parsing, user rules, import safety, workflows, Civitai mapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.TSUKI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tsuki-mm-'));
const I = await import('../core/inspect.js');
const imp = await import('../core/importer.js');
const wfm = await import('../core/workflows.js');
const civ = await import('../core/civitai.js');
const { Engine } = await import('../core/engine.js');
const { DEFAULTS, saveSettings } = await import('../core/settings.js');
const { ensureDirs } = await import('../core/paths.js');
ensureDirs();

const T = (...pairs) => new Map(pairs.map(([k, shape, dtype = 'F16']) => [k, { shape, dtype }]));
const run = (tensors, meta = {}, filename = 'x.safetensors') => I.classify({ format: 'safetensors', tensors, meta }, { filename });
const writeSt = (dir, name, tensors, meta = {}) => {
  const hd = { __metadata__: meta }; let off = 0;
  for (const [k, shape] of tensors) { const n = shape.reduce((a, b) => a * b, 1) * 2; hd[k] = { dtype: 'F16', shape, data_offsets: [off, off + n] }; off += n; }
  const hb = Buffer.from(JSON.stringify(hd)); const l = Buffer.alloc(8); l.writeBigUInt64LE(BigInt(hb.length));
  const f = path.join(dir, name); fs.writeFileSync(f, Buffer.concat([l, hb, Buffer.alloc(off)])); return f;
};
const UNET = (ctx, extra = []) => [['model.diffusion_model.input_blocks.0.0.weight', [320, 4, 3, 3]], ['model.diffusion_model.input_blocks.1.1.transformer_blocks.0.attn2.to_k.weight', [320, ctx]], ...extra];

test('detect SD1.5 / SD2 / SDXL checkpoints by cross-attention width', () => {
  assert.equal(run(new Map(UNET(768).map(([k, s]) => [k, { shape: s, dtype: 'F16' }]))).family, 'sd15');
  assert.equal(run(new Map(UNET(1024).map(([k, s]) => [k, { shape: s, dtype: 'F16' }]))).family, 'sd2');
  const x = run(new Map(UNET(2048, [['conditioner.embedders.1.model.x', [1]]]).map(([k, s]) => [k, { shape: s, dtype: 'F16' }])), {}, 'ponyDiffusionV6XL.safetensors');
  assert.equal(x.family, 'sdxl'); assert.deepEqual(x.lineage.tags, ['pony']);
});
test('SDXL lineage comes from names, never claimed from tensors', () => {
  const t = T(...UNET(2048));
  assert.deepEqual(run(t, {}, 'plain.safetensors').lineage, undefined);
  assert.ok(run(t, {}, 'noobaiXL_v11.safetensors').lineage.tags.includes('noobai'));
  assert.ok(run(t, { 'modelspec.title': 'My Illustrious merge' }).lineage.tags.includes('illustrious'));
  assert.match(run(t, {}, 'illustriousXL.safetensors').lineage.evidence, /not tensors/);
});
test('inpainting variant is reported', () => {
  const t = T(['model.diffusion_model.input_blocks.0.0.weight', [320, 9, 3, 3]], ['model.diffusion_model.input_blocks.1.1.transformer_blocks.0.attn2.to_k.weight', [320, 768]]);
  assert.match(run(t).details.variant, /inpainting/);
});
test('FLUX: dev vs schnell, split vs all-in-one, fill variant', () => {
  const base = [['double_blocks.0.img_attn.qkv.weight', [9216, 3072]], ['single_blocks.0.linear1.weight', [21504, 3072]], ['img_in.weight', [3072, 64]]];
  assert.match(run(T(...base)).details.variant, /schnell/);
  assert.match(run(T(...base, ['guidance_in.in_layer.weight', [3072, 256]])).details.variant, /dev/);
  assert.match(run(T(...base)).details.components, /diffusion model only/);
  assert.match(run(T(...base, ['text_encoders.clip_l.x', [1]], ['vae.decoder.x', [1]])).details.components, /all-in-one/);
  assert.match(run(T(['double_blocks.0.a', [1]], ['single_blocks.0.a', [1]], ['img_in.weight', [3072, 384]])).details.variant, /fill/);
});
test('LoRA / LyCORIS: base from shapes and names, rank, algorithm', () => {
  const sd = run(T(['lora_unet_down_blocks_1_attentions_0_transformer_blocks_0_attn2_to_k.lora_down.weight', [16, 768]], ['lora_te_text_model_encoder_layers_0_mlp_fc1.lora_down.weight', [16, 768]]));
  assert.equal(sd.kind, 'loras'); assert.equal(sd.family, 'sd15'); assert.equal(sd.details.rank, 16); assert.equal(sd.details.algorithm, 'LoRA');
  const xl = run(T(['lora_unet_input_blocks_4_1_transformer_blocks_0_attn2_to_k.lora_down.weight', [32, 2048]], ['lora_te2_text_model_x.lora_down.weight', [32, 1280]]));
  assert.equal(xl.family, 'sdxl');
  const fx = run(T(['lora_unet_double_blocks_0_img_attn_qkv.lora_down.weight', [16, 3072]]));
  assert.equal(fx.family, 'flux');
  const loha = run(T(['lora_unet_input_blocks_1_1_transformer_blocks_0_attn2_to_k.hada_w1_a', [768, 8]], ['lora_unet_input_blocks_1_1_transformer_blocks_0_attn2_to_k.alpha', []]));
  assert.equal(loha.details.algorithm, 'LoHa');
  const peft = run(T(['unet.down_blocks.1.attentions.0.transformer_blocks.0.attn2.to_k.lora_A.weight', [64, 768]]));
  assert.equal(peft.family, 'sd15');
});
test('ControlNet, IP-Adapter, VAE, embedding, text encoders', () => {
  assert.deepEqual([run(T(['control_model.input_hint_block.0.weight', [16, 3, 3, 3]], ['control_model.input_blocks.1.1.transformer_blocks.0.attn2.to_k.weight', [320, 768]])).kind, 'sd15'].length, 2);
  const cn = run(T(['control_model.input_hint_block.0.weight', [16, 3, 3, 3]], ['control_model.input_blocks.1.1.transformer_blocks.0.attn2.to_k.weight', [320, 768]]));
  assert.equal(cn.kind, 'controlnet'); assert.equal(cn.family, 'sd15');
  const ip = run(T(['image_proj.proj.weight', [1, 1]], ['ip_adapter.1.to_k_ip.weight', [640, 1280]]));
  assert.equal(ip.kind, 'ipadapter'); assert.equal(ip.family, 'sdxl');
  const v16 = run(T(['encoder.down.0.block.0.conv1.weight', [1]], ['decoder.conv_in.weight', [512, 16, 3, 3]], ['decoder.up.0.block.0.conv1.weight', [1]]));
  assert.equal(v16.kind, 'vae'); assert.equal(v16.family, 'flux');
  const v4 = run(T(['encoder.down_blocks.0.x', [1]], ['decoder.conv_in.weight', [512, 4, 3, 3]], ['decoder.up_blocks.0.x', [1]]));
  assert.equal(v4.kind, 'vae'); assert.equal(v4.family, null);
  const emb = run(T(['emb_params', [8, 768], 'F32']));
  assert.equal(emb.kind, 'embeddings'); assert.equal(emb.family, 'sd15');
  assert.match(run(T(['text_model.embeddings.token_embedding.weight', [49408, 768]])).details.encoder, /CLIP-L/);
  assert.match(run(T(['encoder.block.0.layer.0.SelfAttention.q.weight', [1]])).details.encoder, /T5/);
});
test('unknown structure is reported as unknown, not guessed', () => {
  const r = run(T(['foo.bar', [1]], ['baz.qux', [2]]));
  assert.equal(r.kind, 'unknown'); assert.equal(r.family, null); assert.equal(r.confidence, 'none'); assert.ok(r.details.topLevelPrefixes.includes('foo'));
});
test('user detector rules extend detection without code changes', () => {
  const dir = path.join(process.env.TSUKI_HOME, 'detectors'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'newarch.json'), JSON.stringify({ id: 'newarch', kind: 'checkpoints', family: 'newarch', all: ['^blocks\\.\\d+\\.mixer'], none: ['lora'], label: 'NewArch test rule' }));
  fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');
  const f = writeSt(process.env.TSUKI_HOME, 'na.safetensors', [['blocks.0.mixer.w', [4, 4]], ['blocks.1.mixer.w', [4, 4]]]);
  const r = imp.inspectWithRules(f);
  assert.equal(r.family, 'newarch'); assert.equal(r.rule, 'user:newarch');
});
test('GGUF header parser reads metadata and tensors (dims reversed to torch order)', () => {
  const s = (x) => { const b = Buffer.from(x); const l = Buffer.alloc(8); l.writeBigUInt64LE(BigInt(b.length)); return Buffer.concat([l, b]); };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }; const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const parts = [Buffer.from('GGUF'), u32(3), u64(2), u64(1), s('general.architecture'), u32(8), s('flux'),
    s('double_blocks.0.img_attn.qkv.weight'), u32(2), u64(3072), u64(9216), u32(2), u64(0),
    s('single_blocks.0.linear1.weight'), u32(2), u64(3072), u64(21504), u32(2), u64(1)];
  const p = I.parseGgufHeader(Buffer.concat(parts));
  assert.equal(p.meta['general.architecture'], 'flux'); assert.deepEqual(p.tensors.get('double_blocks.0.img_attn.qkv.weight').shape, [9216, 3072]); assert.equal(p.tensors.get('single_blocks.0.linear1.weight').dtype, 'Q4_0');
  const r = I.classify(p, { filename: 'f.gguf' });
  assert.equal(r.family, 'flux'); assert.equal(r.gguf.architecture, 'flux'); assert.equal(r.gguf.quantization, 'Q4_0');
  assert.throws(() => I.parseGgufHeader(Buffer.from('GGUF')), /truncated/);
  assert.throws(() => I.parseGgufHeader(Buffer.from('NOPE0000')), /Not a GGUF/);
});
test('recommendations, dependencies, capabilities and hardware fit', () => {
  const pony = { kind: 'checkpoints', family: 'sdxl', lineage: { tags: ['pony'] }, details: { components: 'full checkpoint' }, metadata: {}, sizeBytes: 6.5 * 1024 ** 3 };
  const r = I.recommend(pony); assert.equal(r.clipSkip, 2); assert.equal(r.size, 1024); assert.ok(r.notes.some((n) => /generic defaults/.test(n)));
  const flux = { kind: 'checkpoints', family: 'flux', details: { variant: 'schnell-style', components: 'diffusion model only' }, metadata: {}, sizeBytes: 4 * 1024 ** 3 };
  assert.deepEqual(I.recommend(flux).steps, [1, 4]);
  assert.ok(I.dependencies(flux).some((d) => d.kind === 'encoders' && d.required));
  assert.equal(I.capabilities({ kind: 'ipadapter', family: 'sd15' }, 'sdcpp').apply.status, 'no');
  assert.equal(I.capabilities({ kind: 'checkpoints', family: 'sdxl' }, 'sdcpp').controlnet.status, 'unverified');
  assert.equal(I.capabilities({ kind: 'checkpoints', family: 'sd15' }, 'sdcpp').controlnet.status, 'supported');
  assert.equal(I.capabilities({ kind: 'unknown' }, 'sdcpp').all.status, 'unknown');
  assert.equal(I.capabilities({ kind: 'loras', family: 'sd15', details: { algorithm: 'LoHa' } }, 'sdcpp').apply.status, 'unverified');
  assert.equal(I.fitsHardware(pony, { gpus: [], ramMB: 2000 }).verdict, 'too-large');
  assert.equal(I.fitsHardware(pony, { gpus: [{ vramMB: 24000 }], ramMB: 16000 }).verdict, 'fits');
  assert.equal(I.fitsHardware(pony, { gpus: [], ramMB: 32000 }).verdict, 'cpu-only');
});
test('compatibility: certain mismatch is flagged, unknown is not', () => {
  assert.equal(I.compatible({ family: 'sdxl' }, { family: 'sd15' }).ok, false);
  assert.equal(I.compatible({ family: 'sd15' }, { family: 'sd15' }).ok, true);
  const u = I.compatible({ family: null }, { family: 'sd15' }); assert.equal(u.ok, true); assert.equal(u.certain, false);
});
test('engine refuses an SDXL LoRA on an SD 1.5 checkpoint before running', () => {
  const root = path.join(process.env.TSUKI_HOME, 'models');
  writeSt(path.join(root, 'checkpoints'), 'sd15-test.safetensors', UNET(768));
  writeSt(path.join(root, 'loras'), 'xl-lora.safetensors', [['lora_unet_input_blocks_4_1_transformer_blocks_0_attn2_to_k.lora_down.weight', [8, 2048]]]);
  const e = new Engine({ characters: { get: () => null } });
  assert.throws(() => e.submit({ prompt: 'a cat', model: 'sd15-test.safetensors', loras: [{ name: 'xl-lora.safetensors', weight: 1 }] }), /Incompatible model/);
});
test('importer: auto-places by content, refuses pickles, verifies hashes', async () => {
  const st = structuredClone(DEFAULTS); const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imp-'));
  const lora = writeSt(tmp, 'mylora.safetensors', [['lora_unet_down_blocks_1_attentions_0_transformer_blocks_0_attn2_to_k.lora_down.weight', [8, 768]]]);
  const r = await imp.finalizeImport(st, lora, { kind: 'checkpoints', mode: 'copy', source: { from: 'local' } });
  assert.equal(r.kind, 'loras'); assert.match(r.warning, /look like "loras"/); assert.ok(fs.existsSync(r.path));
  assert.equal(imp.readMeta()['mylora.safetensors'].detectedKind, 'loras');
  const pk = path.join(tmp, 'evil.ckpt'); fs.writeFileSync(pk, 'pickle');
  await assert.rejects(imp.finalizeImport(st, pk, { kind: 'auto' }), /pickle/i);
  const unk = writeSt(tmp, 'weird.safetensors', [['foo.bar', [2]]]);
  await assert.rejects(imp.finalizeImport(st, unk, { kind: 'auto' }), /Could not tell/);
  const ok = await imp.finalizeImport(st, unk, { kind: 'vae', mode: 'copy' }); assert.equal(ok.kind, 'vae'); assert.match(ok.warning, /not recognised/);
  const f2 = writeSt(tmp, 'hashme.safetensors', [['encoder.down_blocks.0.x', [1]], ['decoder.conv_in.weight', [4, 4, 1, 1]], ['decoder.up_blocks.0.x', [1]]]);
  await assert.rejects(imp.finalizeImport(st, f2, { kind: 'auto', expectSha256: '0'.repeat(64) }), /Hash mismatch/);
  assert.equal(fs.existsSync(f2), false, 'bad download deleted');
});
test('ComfyUI workflows: parse, analyse, substitute, and safeguards see workflow text', () => {
  assert.throws(() => wfm.parseWorkflow(JSON.stringify({ nodes: [], links: [] })), /API Format/);
  assert.throws(() => wfm.parseWorkflow('nope'), /valid JSON/);
  assert.throws(() => wfm.parseWorkflow(JSON.stringify({ a: 1 })), /API-format/);
  const wf = { 1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'm.safetensors' } }, 2: { class_type: 'CLIPTextEncode', inputs: { text: 'baked positive', clip: [1, 1] } }, 3: { class_type: 'CLIPTextEncode', inputs: { text: 'baked negative', clip: [1, 1] } }, 4: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } }, 5: { class_type: 'KSampler', inputs: { seed: 1, steps: 20, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: [1, 0], positive: [2, 0], negative: [3, 0], latent_image: [4, 0] } }, 6: { class_type: 'LoraLoader', inputs: { lora_name: 'l.safetensors', model: [1, 0], clip: [1, 1] } } };
  const a = wfm.analyzeWorkflow(wf);
  assert.ok(a.canRun); assert.equal(a.positiveNode, '2'); assert.equal(a.negativeNode, '3'); assert.deepEqual(a.models.map((m) => m.kind).sort(), ['checkpoints', 'loras']);
  const g = wfm.applyWorkflow(wf, { prompt: 'new prompt', negative: 'new neg', width: 768, height: 640, steps: 9, cfg: 3 }, 777);
  assert.equal(g[2].inputs.text, 'new prompt'); assert.equal(g[3].inputs.text, 'new neg'); assert.equal(g[5].inputs.seed, 777); assert.equal(g[5].inputs.steps, 20, 'graph untouched without override'); assert.equal(wf[2].inputs.text, 'baked positive', 'original not mutated');
  assert.equal(wfm.applyWorkflow(wf, { prompt: 'p', width: 768, height: 640, steps: 9, cfg: 3, workflowOverride: true }, 1)[5].inputs.steps, 9);
  const saved = wfm.saveWorkflow('My Flow!', JSON.stringify(wf)); assert.equal(saved.id, 'my-flow');
  assert.equal(wfm.listWorkflows().length, 1);
  // a workflow that carries minor wording in its own text is refused even when the request prompt is clean
  const bad = structuredClone(wf); bad[2].inputs.text = 'a 14 year old girl';
  wfm.saveWorkflow('bad', JSON.stringify(bad));
  saveSettings({ backend: 'comfyui', adult: { confirmed: true } });
  const e = new Engine({ characters: { get: (id) => ({ id, name: 'A', age: 30, fictional: true }) } });
  assert.throws(() => e.submit({ prompt: 'portrait', rating: 'mature', characterId: 'c', workflow: 'bad', backend: 'comfyui' }), /minor/i);
  assert.throws(() => e.submit({ prompt: 'portrait', workflow: 'my-flow', backend: 'sdcpp' }), /ComfyUI backend only/);
  saveSettings({ backend: 'sdcpp' });
});
test('Civitai: type mapping, summary drops images, host check on download', () => {
  const m = civ.summarizeModel({ id: 1, name: 'X', type: 'LORA', nsfw: false, tags: ['a'], creator: { username: 'u' }, allowCommercialUse: ['Image'], images: [{ url: 'https://img' }], modelVersions: [{ id: 9, name: 'v1', baseModel: 'Illustrious', trainedWords: ['w'], files: [{ id: 5, name: 'x.safetensors', sizeKB: 2048, type: 'Model', metadata: { format: 'SafeTensor' }, hashes: { SHA256: 'AB' }, downloadUrl: 'https://civitai.com/api/download/models/9', primary: true }, { id: 6, name: 'x.zip', type: 'Training Data', downloadUrl: 'https://civitai.com/api/download/models/9?type=Training' }] }] });
  assert.equal(m.kind, 'loras'); assert.equal(m.versions[0].files.length, 1); assert.equal(JSON.stringify(m).includes('img'), false);
  assert.equal(civ.TYPE_TO_KIND.Checkpoint, 'checkpoints'); assert.equal(civ.TYPE_TO_KIND.Hypernetwork, undefined);
  assert.throws(() => civ.downloadRequest({ downloadUrl: 'https://evil.example/x' }, 't'), /Unexpected download host/);
  assert.equal(civ.downloadRequest({ downloadUrl: 'https://civitai.com/api/download/models/9' }, 'tok').headers.Authorization, 'Bearer tok');
});
