// Model inspector: reads only file HEADERS (safetensors JSON header, GGUF header) and works out what a file is
// from its tensor names and shapes. No weights are loaded, nothing is executed, pickle files are never opened.
//
// Extending: detection is a list of rules. Built-in rules are below. Users can add their own as JSON files in
// <data>/detectors/*.json (see docs/MODELS.md), so a new architecture does not need a code change.
import fs from 'node:fs';
import path from 'node:path';

const MAX_HEADER = 256 * 1024 * 1024;

// ---------- header readers ----------
export function parseSafetensorsHeader(buf) {
  const len = Number(buf.readBigUInt64LE(0));
  if (len <= 0 || len > MAX_HEADER || buf.length < 8 + len) throw new Error('Not a valid safetensors header');
  const j = JSON.parse(buf.subarray(8, 8 + len).toString('utf8'));
  const meta = j.__metadata__ || {};
  const tensors = new Map();
  for (const [k, v] of Object.entries(j)) if (k !== '__metadata__') tensors.set(k, { shape: v.shape || [], dtype: v.dtype || '?' });
  return { format: 'safetensors', tensors, meta, headerBytes: 8 + len };
}
export function safetensorsHeaderLength(first8) { return Number(first8.readBigUInt64LE(0)); }

const GGML_TYPES = { 0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 6: 'Q5_0', 7: 'Q5_1', 8: 'Q8_0', 9: 'Q8_1', 10: 'Q2_K', 11: 'Q3_K', 12: 'Q4_K', 13: 'Q5_K', 14: 'Q6_K', 15: 'Q8_K', 30: 'BF16' };
export function parseGgufHeader(buf) {
  let o = 0;
  const need = (n) => { if (o + n > buf.length) throw new Error('GGUF header truncated'); };
  const u32 = () => { need(4); const v = buf.readUInt32LE(o); o += 4; return v; };
  const u64 = () => { need(8); const v = Number(buf.readBigUInt64LE(o)); o += 8; return v; };
  const str = () => { const n = u64(); need(n); const s = buf.toString('utf8', o, o + n); o += n; return s; };
  if (buf.toString('latin1', 0, 4) !== 'GGUF') throw new Error('Not a GGUF file');
  o = 4; const version = u32(); const nT = u64(); const nKV = u64();
  if (nT > 200000 || nKV > 100000) throw new Error('Implausible GGUF header');
  const val = (t) => {
    switch (t) {
      case 0: need(1); return buf.readUInt8(o++);
      case 1: need(1); return buf.readInt8(o++);
      case 2: need(2); { const v = buf.readUInt16LE(o); o += 2; return v; }
      case 3: need(2); { const v = buf.readInt16LE(o); o += 2; return v; }
      case 4: return u32();
      case 5: need(4); { const v = buf.readInt32LE(o); o += 4; return v; }
      case 6: need(4); { const v = buf.readFloatLE(o); o += 4; return v; }
      case 7: need(1); return buf.readUInt8(o++) !== 0;
      case 8: return str();
      case 9: { const et = u32(); const n = u64(); if (n > 1e6) throw new Error('array too large'); const a = []; for (let i = 0; i < n; i++) { const v = val(et); if (i < 8) a.push(v); } return a; }
      case 10: return u64();
      case 11: need(8); { const v = Number(buf.readBigInt64LE(o)); o += 8; return v; }
      case 12: need(8); { const v = buf.readDoubleLE(o); o += 8; return v; }
      default: throw new Error('Unknown GGUF value type ' + t);
    }
  };
  const meta = {};
  for (let i = 0; i < nKV; i++) { const k = str(); const t = u32(); meta[k] = val(t); }
  const tensors = new Map();
  for (let i = 0; i < nT; i++) {
    const name = str(); const nd = u32(); const dims = []; for (let d = 0; d < nd; d++) dims.push(u64());
    const type = u32(); u64();
    tensors.set(name, { shape: dims.reverse(), dtype: GGML_TYPES[type] || `type${type}` }); // GGUF stores dims innermost-first
  }
  return { format: 'gguf', version, tensors, meta, headerBytes: o };
}

export function readHeaderFromFile(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(8); fs.readSync(fd, head, 0, 8, 0);
    if (head.toString('latin1', 0, 4) === 'GGUF') {
      // Header size is unknown up front: read growing prefixes until it parses.
      const size = fs.fstatSync(fd).size;
      for (let n = 1 << 20; ; n *= 4) {
        const len = Math.min(n, size); const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, 0);
        try { return parseGgufHeader(b); } catch (e) { if (len >= size || len >= MAX_HEADER || !/truncated/.test(e.message)) throw e; }
      }
    }
    const len = safetensorsHeaderLength(head);
    if (len <= 0 || len > MAX_HEADER) throw new Error('Not a safetensors or GGUF file');
    const b = Buffer.alloc(8 + len); fs.readSync(fd, b, 0, 8 + len, 0);
    return parseSafetensorsHeader(b);
  } finally { fs.closeSync(fd); }
}

// Same thing over HTTP Range requests, so a remote file can be inspected before it is downloaded.
export async function readHeaderFromUrl(url, headers = {}) {
  const get = async (a, b) => { const r = await fetch(url, { headers: { ...headers, Range: `bytes=${a}-${b}` }, redirect: 'follow' }); if (r.status !== 206 && r.status !== 200) throw new Error(`HTTP ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
  const first = await get(0, (1 << 20) - 1);
  if (first.toString('latin1', 0, 4) === 'GGUF') {
    let b = first;
    for (let n = 1 << 22; ; n *= 4) { try { return parseGgufHeader(b); } catch (e) { if (!/truncated/.test(e.message) || n > MAX_HEADER) throw e; b = await get(0, n - 1); } }
  }
  const len = safetensorsHeaderLength(first);
  if (len <= 0 || len > MAX_HEADER) throw new Error('Not a safetensors or GGUF file');
  const b = first.length >= 8 + len ? first : await get(0, 8 + len - 1);
  return parseSafetensorsHeader(b);
}

// ---------- helpers ----------
const prod = (s) => s.reduce((a, b) => a * b, 1);
function stats(tensors) {
  let params = 0; const dt = {};
  for (const t of tensors.values()) { const n = prod(t.shape); params += n; dt[t.dtype] = (dt[t.dtype] || 0) + n; }
  const main = Object.entries(dt).sort((a, b) => b[1] - a[1])[0]?.[0] || '?';
  return { params, dtype: main, dtypes: Object.keys(dt) };
}
// Find first tensor whose name matches a regexp.
const find = (T, re) => { for (const [k, v] of T) if (re.test(k)) return [k, v]; return null; };
const anyKey = (T, re) => { for (const k of T.keys()) if (re.test(k)) return true; return false; };

// ---------- built-in rules ----------
// Each rule returns null or a partial result {kind, family, details}. First confident match wins.
const CTX = { 768: 'sd15', 1024: 'sd2', 2048: 'sdxl', 1280: 'sdxl_refiner' };

function unetContextDim(T) {
  const hit = find(T, /attn2\.to_k\.weight$/) || find(T, /attn2_to_k\.weight$/);
  return hit ? hit[1].shape[1] : null;
}

const RULES = [
  { id: 'embedding', run(T, meta) {
    if (T.has('emb_params') || anyKey(T, /^string_to_param/)) { const t = T.get('emb_params'); const dim = t?.shape.at(-1); return { kind: 'embeddings', family: dim === 768 ? 'sd15' : dim === 1024 ? 'sd2' : null, details: { vectors: t?.shape[0], dim } }; }
    if (T.size <= 2 && T.has('clip_l') && T.has('clip_g')) return { kind: 'embeddings', family: 'sdxl', details: { vectors: T.get('clip_l').shape[0] } };
    if (T.size === 1 && !/lora|\.weight$|\.bias$/.test([...T.keys()][0])) { const t = [...T.values()][0]; if (t.shape.length === 2 && [768, 1024].includes(t.shape[1]) && t.shape[0] <= 64) return { kind: 'embeddings', family: t.shape[1] === 768 ? 'sd15' : 'sd2', details: { vectors: t.shape[0], dim: t.shape[1] }, confidence: 'medium' }; }
    return null;
  } },
  { id: 'ip-adapter', run(T) {
    if (!(anyKey(T, /^image_proj\./) && anyKey(T, /^ip_adapter\./)) && !anyKey(T, /to_k_ip\.weight$/)) return null;
    const t = T.get('ip_adapter.1.to_k_ip.weight');
    const family = t ? (t.shape[0] === 320 ? 'sd15' : t.shape[0] === 640 ? 'sdxl' : null) : null;
    const plus = anyKey(T, /^image_proj\.latents/);
    return { kind: 'ipadapter', family, details: { variant: plus ? 'plus (patch tokens, needs ViT-H CLIP vision)' : 'base' } };
  } },
  { id: 'controlnet', run(T) {
    if (!anyKey(T, /^control_model\.|controlnet_cond_embedding|^zero_convs|input_hint_block|controlnet_blocks/)) return null;
    if (anyKey(T, /double_blocks|transformer_blocks/) && anyKey(T, /controlnet_blocks/)) return { kind: 'controlnet', family: 'flux', details: {} };
    const ctx = unetContextDim(T);
    const hint = find(T, /input_hint_block\.0\.weight$|controlnet_cond_embedding\.conv_in\.weight$/);
    return { kind: 'controlnet', family: CTX[ctx] || null, details: { hintChannels: hint ? hint[1].shape[1] : null } };
  } },
  { id: 'lora', run(T, meta) {
    const lyco = anyKey(T, /hada_w|lokr_w|\.hada_|\.lokr_|\.oft_|glora/);
    const lora = anyKey(T, /lora_down|lora_up|\.lora_A|\.lora_B|\.lora\.down|\.lora\.up|lora_unet_|lora_te/) || lyco;
    if (!lora) return null;
    let rank = null;
    const dn = find(T, /lora_down\.weight$|\.lora_A\.weight$|\.lora\.down\.weight$/);
    if (dn) rank = Math.min(...dn[1].shape.slice(0, 2));
    // family: prefer tensor shapes, then names, then training metadata
    let family = null; const why = [];
    if (anyKey(T, /double_blocks|single_blocks|single_transformer_blocks|transformer_blocks.*(img_attn|add_q_proj)/)) { family = 'flux'; why.push('flux block names'); }
    else {
      const kq = find(T, /attn2[._]to_k.*(lora_down|lora_A|lora\.down)/);
      if (kq) { const dim = Math.max(...kq[1].shape.slice(-2)); family = CTX[dim] || null; if (dim === 768 || dim === 1024 || dim === 2048) why.push(`cross-attention input ${dim}`); }
      if (!family && anyKey(T, /lora_te2|text_encoder_2|conditioner\.embedders\.1|lora_te1/)) { family = 'sdxl'; why.push('two text encoders'); }
      if (!family && anyKey(T, /transformer_blocks[._][1-9][._]/)) { family = 'sdxl'; why.push('deep transformer blocks'); }
      if (!family && anyKey(T, /lora_te_|text_encoder\.|lora_unet_/)) { family = 'sd15'; why.push('single text encoder (SD 1.x/2.x style), inferred'); }
    }
    const bm = meta.ss_base_model_version || '';
    if (!family && /xl/i.test(bm)) family = 'sdxl';
    if (!family && /sd_v1|sd1/i.test(bm)) family = 'sd15';
    const algo = lyco ? ((anyKey(T, /hada_/) && 'LoHa') || (anyKey(T, /lokr_/) && 'LoKr') || (anyKey(T, /\.oft_/) && 'OFT') || 'LyCORIS') : 'LoRA';
    const modules = ['unet', 'text encoder'].filter((m) => (m === 'unet' ? anyKey(T, /unet|diffusion_model|down_blocks|transformer/) : anyKey(T, /lora_te|text_encoder|text_model/)));
    return { kind: 'loras', family, details: { algorithm: algo, rank, modules, familyEvidence: why.join(', ') || null, trigger: meta.ss_tag_frequency ? 'has training tag frequencies' : null } };
  } },
  { id: 'flux', run(T) {
    if (!(anyKey(T, /(^|\.)double_blocks\./) && anyKey(T, /(^|\.)single_blocks\./)) && !anyKey(T, /single_transformer_blocks\./)) return null;
    const img = find(T, /(^|\.)img_in\.weight$/);
    const inCh = img ? img[1].shape[1] : null;
    const guidance = anyKey(T, /(^|\.)guidance_in\./);
    const variant = inCh === 384 ? 'fill/inpaint (384 in-channels)' : inCh === 128 ? 'control (128 in-channels)' : guidance ? 'dev-style (guidance-distilled)' : 'schnell-style (no guidance embedding)';
    return { kind: 'checkpoints', family: 'flux', details: { variant, inChannels: inCh, components: anyKey(T, /^text_encoders\.|^vae\.|^first_stage_model\./) ? 'all-in-one checkpoint (includes text encoders and VAE)' : 'diffusion model only (needs separate text encoders and VAE)' } };
  } },
  { id: 'sd3', run(T) { return anyKey(T, /joint_blocks\./) ? { kind: 'checkpoints', family: 'sd3', details: {} } : null; } },
  { id: 'sd-unet', run(T) {
    const isUnet = anyKey(T, /(^|\.)input_blocks\.|^down_blocks\.|model\.diffusion_model\./);
    if (!isUnet) return null;
    const ctx = unetContextDim(T);
    const adm = find(T, /label_emb\.0\.0\.weight$/);
    const conv0 = find(T, /input_blocks\.0\.0\.weight$|conv_in\.weight$/);
    let family = CTX[ctx] || null;
    if (adm && adm[1].shape[1] === 2560) family = 'sdxl_refiner';
    const hasVae = anyKey(T, /first_stage_model\./), hasTE = anyKey(T, /cond_stage_model\.|conditioner\.embedders\./);
    const full = hasVae && hasTE;
    const inCh = conv0 ? conv0[1].shape[1] : null;
    const variant = inCh === 9 ? 'inpainting (9 in-channels)' : inCh === 8 ? 'instruct-pix2pix (8 in-channels)' : 'standard';
    const nunet = [...T.keys()].filter((k) => /diffusion_model|input_blocks|down_blocks/.test(k)).length;
    return { kind: 'checkpoints', family, details: { contextDim: ctx, variant, components: full ? 'full checkpoint (UNet + text encoder(s) + VAE)' : 'UNet only', ...(nunet ? {} : {}), vPrediction: T.has('v_pred') || undefined } };
  } },
  { id: 'vae', run(T) {
    if (!(anyKey(T, /^encoder\.down|^first_stage_model\.encoder|^decoder\.up|^decoder\.conv_in/) && anyKey(T, /decoder\.(conv_in|up)/))) return null;
    const ci = find(T, /decoder\.conv_in\.weight$/);
    const latent = ci ? ci[1].shape[1] : null;
    const family = latent === 16 ? 'flux' : null; // 16-channel VAE: FLUX / SD3. 4-channel VAEs are shared by SD 1.x / 2.x / SDXL.
    return { kind: 'vae', family, details: { latentChannels: latent, note: latent === 4 ? 'SD 1.x/2.x/SDXL VAEs share this layout, so the base cannot be told from tensors alone' : latent === 16 ? '16-channel latent (FLUX or SD3 VAE)' : null } };
  } },
  { id: 'text-encoder', run(T) {
    if (anyKey(T, /^encoder\.block\.\d+\.layer\.0\.SelfAttention/) || anyKey(T, /^shared\.weight$/)) return { kind: 'encoders', family: null, details: { encoder: 'T5 (e.g. t5xxl, used by FLUX/SD3)' } };
    const emb = find(T, /text_model\.embeddings\.token_embedding\.weight$|embeddings\.token_embedding\.weight$/);
    if (emb) { const d = emb[1].shape[1]; return { kind: 'encoders', family: null, details: { encoder: d === 768 ? 'CLIP-L' : d === 1280 ? 'CLIP-G / bigG' : `CLIP (${d})` } }; }
    return null;
  } },
  { id: 'upscaler', run(T) {
    if (anyKey(T, /^model\.0\.weight$|RRDB|body\.\d+\.rdb|conv_first/) && !anyKey(T, /attn|diffusion_model/)) return { kind: 'upscalers', family: null, details: { note: 'ESRGAN-style' } };
    return null;
  } },
];

// ---------- user rules ----------
// <data>/detectors/*.json: { id, kind, family, all:[regex], any:[regex], none:[regex], details:{...}, label }
export function loadUserRules(dir) {
  const out = [];
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        const list = Array.isArray(r) ? r : [r];
        for (const x of list) {
          if (!x.id || !x.kind || !x.family) continue;
          const rx = (a) => (a || []).map((s) => new RegExp(s));
          const all = rx(x.all), any = rx(x.any), none = rx(x.none);
          out.push({ id: 'user:' + x.id, user: true, run(T) {
            const has = (re) => anyKey(T, re);
            if (all.every(has) && (!any.length || any.some(has)) && !none.some(has)) return { kind: x.kind, family: x.family, details: { ...(x.details || {}), rule: x.label || x.id } };
            return null;
          } });
        }
      } catch { /* ignore a bad file */ }
    }
  } catch { /* no dir */ }
  return out;
}

// ---------- lineage (what finetune family an SDXL-class file belongs to) ----------
// Tensors cannot tell Pony from Illustrious from NoobAI: they are all SDXL. Only names, metadata and catalog tags can.
// So lineage is reported with its evidence and marked "from name/metadata", never as a tensor fact.
const LINEAGE = [
  ['noobai', /noob[\s_-]?ai|noobxl/i], ['illustrious', /illustrious|illust(?:rious)?xl|wai[\s_-]?illu/i],
  ['pony', /pony|ponyxl|\bpdxl\b|score_9/i], ['turbo', /turbo/i], ['lightning', /lightning/i], ['lcm', /\blcm\b/i],
];
export function detectLineage(...texts) {
  const s = texts.filter(Boolean).join(' | ');
  const out = [];
  for (const [id, re] of LINEAGE) if (re.test(s)) out.push(id);
  return out;
}

// ---------- main entry ----------
export function classify(parsed, { filename = '', extraRules = [], hints = [] } = {}) {
  const T = parsed.tensors, meta = parsed.meta || {};
  const st = stats(T);
  let hit = null, rule = null;
  for (const r of [...extraRules, ...RULES]) { const x = r.run(T, meta); if (x && (x.kind || x.family)) { hit = x; rule = r.id; break; } }
  const res = { format: parsed.format, tensorCount: T.size, params: st.params, dtype: st.dtype, dtypes: st.dtypes, kind: hit?.kind || 'unknown', family: hit?.family || null, rule, details: hit?.details || {}, confidence: hit ? (hit.family ? (hit.confidence || 'high') : 'medium') : 'none' };
  if (parsed.format === 'gguf') { res.gguf = { architecture: parsed.meta['general.architecture'] || null, name: parsed.meta['general.name'] || null, quantization: res.dtype, version: parsed.version }; }
  // SDXL-class lineage from name / metadata / external hints (Civitai baseModel etc.)
  if (res.family === 'sdxl' || res.family === 'sdxl_refiner') {
    const lin = detectLineage(filename, meta['modelspec.title'], meta['ss_output_name'], meta['ss_sd_model_name'], meta['modelspec.architecture'], ...hints);
    if (lin.length) res.lineage = { tags: lin, evidence: 'file name / metadata / source listing (not tensors)' };
  }
  if (!hit) res.details = { topLevelPrefixes: [...new Set([...T.keys()].map((k) => k.split('.')[0]))].slice(0, 12), note: 'Architecture not recognised. Add a detector rule (docs/MODELS.md) or use it directly in a backend that supports it.' };
  res.metadata = {};
  for (const k of ['modelspec.title', 'modelspec.author', 'modelspec.license', 'modelspec.architecture', 'modelspec.implementation', 'ss_base_model_version', 'ss_sd_model_name', 'ss_network_module', 'ss_network_dim', 'ss_output_name', 'ss_resolution', 'ss_clip_skip']) if (meta[k] != null && meta[k] !== '') res.metadata[k] = String(meta[k]).slice(0, 160);
  return res;
}

const cache = new Map();
export function inspectFile(file, opts = {}) {
  const st = fs.statSync(file);
  const key = `${file}|${st.size}|${st.mtimeMs}`;
  if (cache.has(key)) return cache.get(key);
  let r;
  const lower = file.toLowerCase();
  if (/\.(ckpt|pt|pth|bin)$/.test(lower)) r = { format: 'pickle', kind: 'unknown', family: null, confidence: 'none', details: { note: 'Pickle-based file. Not opened (pickles can run code). Convert it to .safetensors to inspect and use it safely.' }, metadata: {}, sizeBytes: st.size };
  else {
    try { r = classify(readHeaderFromFile(file), { filename: path.basename(file), ...opts }); r.sizeBytes = st.size; }
    catch (e) { r = { format: 'unknown', kind: 'unknown', family: null, confidence: 'none', details: { error: e.message }, metadata: {}, sizeBytes: st.size }; }
  }
  cache.set(key, r);
  return r;
}

// ---------- family knowledge: defaults, hardware, licenses, capabilities ----------
// These are GENERIC defaults for an architecture, not claims about a specific fine-tune. The UI labels them that way.
export const FAMILIES = {
  sd15: { label: 'Stable Diffusion 1.x', native: 512, maxSide: 768, steps: [20, 30], cfg: [6, 8], sampler: 'euler_a', clipSkip: 1, license: 'CreativeML OpenRAIL-M (base model; fine-tunes may differ)', vramGB: 4 },
  sd2: { label: 'Stable Diffusion 2.x', native: 768, maxSide: 1024, steps: [20, 30], cfg: [6, 9], sampler: 'euler_a', clipSkip: 1, license: 'CreativeML OpenRAIL++-M (base model)', vramGB: 6 },
  sdxl: { label: 'Stable Diffusion XL', native: 1024, maxSide: 1536, steps: [25, 35], cfg: [5, 7], sampler: 'euler_a', clipSkip: 1, license: 'CreativeML OpenRAIL++-M (base model; fine-tunes may differ)', vramGB: 8 },
  sdxl_refiner: { label: 'SDXL refiner', native: 1024, maxSide: 1024, steps: [15, 25], cfg: [5, 7], sampler: 'euler', clipSkip: 1, license: 'CreativeML OpenRAIL++-M (base model)', vramGB: 8 },
  flux: { label: 'FLUX.1', native: 1024, maxSide: 1536, steps: [20, 28], cfg: [1, 1], sampler: 'euler', clipSkip: 0, license: 'FLUX.1 [dev]: non-commercial license. FLUX.1 [schnell]: Apache-2.0. Check the model page for the exact variant.', vramGB: 16 },
  sd3: { label: 'Stable Diffusion 3.x', native: 1024, maxSide: 1536, steps: [25, 35], cfg: [4, 6], sampler: 'euler', clipSkip: 0, license: 'Stability AI Community License (check terms)', vramGB: 10 },
};
const LINEAGE_DEFAULTS = {
  pony: { label: 'Pony Diffusion XL lineage', clipSkip: 2, cfg: [6, 8], steps: [25, 30], note: 'Pony-style models are trained with quality tags such as score_9, score_8_up and expect CLIP skip 2. Read the model page.' },
  illustrious: { label: 'Illustrious XL lineage', clipSkip: 2, cfg: [5, 7], steps: [25, 30], note: 'Trained on booru-style tags. Native 1024px; some versions support larger sizes. Read the model page.' },
  noobai: { label: 'NoobAI-XL lineage', clipSkip: 2, cfg: [4, 6], steps: [28, 32], note: 'Built on Illustrious. Booru-style tags. Read the model page for the version\'s recommended settings.' },
  turbo: { label: 'Turbo / distilled', steps: [1, 4], cfg: [0, 1.5], note: 'Distilled for very few steps. Use low CFG.' },
  lightning: { label: 'Lightning / distilled', steps: [4, 8], cfg: [1, 2], note: 'Distilled for few steps. Use low CFG.' },
  lcm: { label: 'LCM', steps: [4, 8], cfg: [1, 2], sampler: 'lcm', note: 'Latent-consistency model: few steps, low CFG.' },
};

export function recommend(info) {
  const fam = FAMILIES[info.family];
  if (!fam || info.kind !== 'checkpoints') return null;
  const r = { steps: fam.steps, cfg: fam.cfg, size: fam.native, maxSide: fam.maxSide, sampler: fam.sampler, clipSkip: fam.clipSkip, notes: [] };
  for (const t of info.lineage?.tags || []) { const l = LINEAGE_DEFAULTS[t]; if (!l) continue; Object.assign(r, Object.fromEntries(Object.entries(l).filter(([k]) => ['steps', 'cfg', 'clipSkip', 'sampler'].includes(k)))); if (l.note) r.notes.push(l.note); }
  if (info.family === 'flux') {
    const sch = /schnell/i.test(info.details?.variant || '') || /schnell/i.test(info.metadata?.['modelspec.title'] || '');
    if (sch) { r.steps = [1, 4]; r.notes.push('Schnell-style: 1 to 4 steps.'); }
    r.notes.push('Needs separate CLIP-L, T5-XXL and a 16-channel VAE (ae). Guidance is set with the guidance value, CFG stays 1.');
  }
  r.notes.push('These are generic defaults for the architecture, not tested settings for this exact file.');
  return r;
}

export function dependencies(info) {
  const d = [];
  if (info.kind === 'checkpoints') {
    if ((info.family === 'flux' || info.family === 'sd3') && !/all-in-one/.test(info.details?.components || '')) d.push({ kind: 'encoders', need: info.family === 'flux' ? 'CLIP-L + T5-XXL' : 'CLIP-L + CLIP-G + T5-XXL', required: true }, { kind: 'vae', need: '16-channel VAE (ae.safetensors)', required: true });
    else if (/UNet only/.test(info.details?.components || '')) d.push({ kind: 'vae', need: 'a matching VAE', required: true }, { kind: 'encoders', need: 'text encoder(s)', required: true });
    else if (info.family === 'sdxl') d.push({ kind: 'vae', need: 'optional: sdxl-vae-fp16-fix if you see black or NaN images in fp16', required: false });
  }
  if (info.kind === 'loras' || info.kind === 'controlnet' || info.kind === 'ipadapter') d.push({ kind: 'checkpoints', need: `a ${FAMILIES[info.family]?.label || 'matching'} checkpoint`, required: true });
  if (info.kind === 'ipadapter') d.push({ kind: 'encoders', need: 'CLIP vision encoder (ViT-H for most SD1.5 adapters, ViT-bigG for some SDXL ones)', required: true });
  return d;
}

// What can honestly be done with this file, per backend. 'supported' means the backend documents it; 'unverified'
// means it should work in principle but this app has not tested it; 'no' means the backend cannot.
export function capabilities(info, backend) {
  const kind = info.kind, fam = info.family;
  const S = (status, note) => ({ status, note });
  if (kind === 'unknown') return { all: S('unknown', 'Not recognised, so no capabilities are claimed.') };
  if (backend === 'openai') return { all: S('no', 'The API backend uses the provider\'s own hosted models, not local files.') };
  const sd = backend === 'sdcpp';
  if (kind === 'checkpoints') {
    const ok = ['sd15', 'sd2', 'sdxl', 'flux', 'sd3'].includes(fam);
    const base = ok ? 'supported' : 'unverified';
    return { txt2img: S(base), img2img: S(base), inpaint: S(base), outpaint: S(base, 'Built from inpaint.'), lora: S(base), controlnet: sd ? (fam === 'sd15' ? S('supported', 'stable-diffusion.cpp documents ControlNet for SD 1.x.') : S('unverified', 'stable-diffusion.cpp documents ControlNet for SD 1.x only. Use ComfyUI for other bases.')) : S(backend === 'a1111' ? 'unverified' : 'supported', backend === 'a1111' ? 'Needs the ControlNet extension on the server.' : 'Depends on the nodes installed on the server.'), ipAdapter: sd ? S('no', 'stable-diffusion.cpp has no IP-Adapter. Use ComfyUI.') : S('unverified', 'Needs IP-Adapter custom nodes or extension.') };
  }
  if (kind === 'loras') return { apply: fam ? S('supported', sd && info.details?.algorithm !== 'LoRA' ? `${info.details.algorithm}: not documented for stable-diffusion.cpp, try ComfyUI` : '') : S('unverified', 'Base model not detected.'), ...(sd && info.details?.algorithm !== 'LoRA' ? { apply: S('unverified', `${info.details.algorithm} (LyCORIS) is not documented for stable-diffusion.cpp. ComfyUI supports it.`) } : {}) };
  if (kind === 'controlnet') return { apply: sd ? (fam === 'sd15' ? S('supported') : S('unverified', 'stable-diffusion.cpp documents ControlNet for SD 1.x only.')) : S('supported') };
  if (kind === 'ipadapter') return { apply: sd ? S('no', 'stable-diffusion.cpp has no IP-Adapter. Use ComfyUI.') : S('unverified', 'Needs IP-Adapter custom nodes or extension.') };
  if (kind === 'embeddings') return { apply: sd ? S('supported', 'Used by name in the prompt.') : S('supported') };
  if (kind === 'vae' || kind === 'encoders' || kind === 'upscalers') return { apply: S('supported') };
  return { all: S('unverified') };
}

// Does this file fit the machine? Rough rule: weights + ~15% + working memory. Real use varies with size and backend.
export function fitsHardware(info, hw) {
  if (!info.sizeBytes || info.kind !== 'checkpoints') return null;
  const gb = info.sizeBytes / 1024 ** 3;
  const needVram = gb * 1.15 + (info.family === 'flux' ? 6 : 1.5); // flux: text encoders as well
  const gpu = (hw?.gpus || []).reduce((m, g) => Math.max(m, (g.vramMB || 0) / 1024), 0);
  const ram = (hw?.ramMB || 0) / 1024;
  const needRam = gb * 1.3 + (info.family === 'flux' ? 8 : 2);
  let verdict, where;
  if (gpu && gpu >= needVram) { verdict = 'fits'; where = `GPU (${gpu.toFixed(0)} GB VRAM)`; }
  else if (ram && ram >= needRam) { verdict = gpu ? 'cpu-offload' : 'cpu-only'; where = `system RAM (${ram.toFixed(0)} GB), slow on CPU`; }
  else { verdict = 'too-large'; where = `needs about ${needRam.toFixed(0)} GB RAM or ${needVram.toFixed(0)} GB VRAM`; }
  return { verdict, where, estimateVramGB: +needVram.toFixed(1), estimateRamGB: +needRam.toFixed(1), sizeGB: +gb.toFixed(2), note: 'Estimate from file size. Real use depends on image size and backend.' };
}

// Is a LoRA / ControlNet / adapter compatible with the chosen checkpoint? Only definite when both are known.
export function compatible(aux, ckpt) {
  if (!aux?.family || !ckpt?.family) return { ok: true, certain: false, reason: 'One of the two files was not identified, so compatibility is not checked.' };
  const norm = (f) => (f === 'sdxl_refiner' ? 'sdxl' : f);
  if (norm(aux.family) === norm(ckpt.family)) return { ok: true, certain: true };
  return { ok: false, certain: true, reason: `${FAMILIES[aux.family]?.label || aux.family} file used with a ${FAMILIES[ckpt.family]?.label || ckpt.family} checkpoint.` };
}

export function describe(info, { backend = 'sdcpp', hw = null } = {}) {
  return { ...info, label: FAMILIES[info.family]?.label || null, recommended: recommend(info), dependencies: dependencies(info), capabilities: capabilities(info, backend), hardware: fitsHardware(info, hw), license: info.metadata?.['modelspec.license'] || FAMILIES[info.family]?.license || null };
}
