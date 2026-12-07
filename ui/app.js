import { $, $$, h, api, toast, fileToDataUrl, imgUrl, fmtMB, pickImage } from './lib.js';
import { renderEdit } from './edit.js';

export const S = { settings: null, hw: null, models: {}, jobs: new Map(), tasks: new Map(), characters: [], presets: [], view: 'create', draft: null, setup: null, listeners: new Set() };
const SAMPLERS = ['euler_a', 'euler', 'heun', 'dpm2', 'dpm++2s_a', 'dpm++2m', 'dpm++2mv2', 'lcm', 'ddim_trailing', 'tcd', 'ipndm'];
const SIZES = [['512x512', 512, 512], ['512x768', 512, 768], ['768x512', 768, 512], ['768x768', 768, 768], ['1024x1024', 1024, 1024], ['832x1216', 832, 1216], ['1216x832', 1216, 832]];
const MODEL_RANK = { sdxl: 0, flux: 1, sd3: 2, sd1: 3 };
// The best checkpoint already on disk, so the first Generate does not need a model picked by hand.
function bestCheckpoint() {
  const list = S.models.checkpoints || [];
  const score = (m) => (MODEL_RANK[m.family] ?? 4) * 1e9 - (m.sizeMB || 0);
  return [...list].sort((a, b) => score(a) - score(b))[0]?.name || '';
}
const suggestForModel = async (model) => { try { return await api('GET', `/suggest?model=${encodeURIComponent(model || '')}`); } catch { return null; } };
// Apply a model's recommended settings. Steps, CFG, sampler and size always follow the model; the
// negative prompt is only filled when it is still empty, so a prompt the person wrote is never overwritten.
function applySuggestion(st, s, draw) {
  if (!s || !s.family) return;
  const changed = st.steps !== s.steps || st.cfg !== s.cfg || st.sampler !== s.sampler || st.width !== s.width || st.height !== s.height;
  st.steps = s.steps; st.cfg = s.cfg; st.sampler = s.sampler; st.width = s.width; st.height = s.height;
  st.clipSkip = s.clipSkip || 0;
  if (!st.negative) st.negative = s.negative || '';
  st.qualityWhy = s.why;
  if (changed) draw();
}

export async function refresh(what = ['models', 'characters', 'presets']) {
  const jobs = [];
  if (what.includes('models')) jobs.push(api('GET', '/models').then((m) => (S.models = m)));
  if (what.includes('characters')) jobs.push(api('GET', '/characters').then((c) => (S.characters = c)));
  if (what.includes('models')) jobs.push(api('GET', '/workflows').then((w) => (S.workflows = w)).catch(() => {}));
  if (what.includes('presets')) jobs.push(api('GET', '/presets').then((c) => (S.presets = c)));
  await Promise.all(jobs);
}

function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('job', (e) => { const j = JSON.parse(e.data); S.jobs.set(j.id, j); S.listeners.forEach((f) => f('job', j)); updatePill(); if (j.status === 'done') S.listeners.forEach((f) => f('done', j)); if (j.status === 'error') toast(j.error, true); });
  es.addEventListener('task', (e) => { const t = JSON.parse(e.data); S.tasks.set(t.id, t); S.listeners.forEach((f) => f('task', t)); if (t.status === 'done') { refresh(['models']).then(() => S.listeners.forEach((f) => f('models'))); updateEngine(); toast(`${t.title}: done`); } if (t.status === 'error') toast(`${t.title}: ${t.error}`, true); });
}
function updatePill() {
  const active = [...S.jobs.values()].filter((j) => j.status === 'running' || j.status === 'queued');
  const p = $('#queue-pill');
  p.classList.toggle('hidden', !active.length);
  p.textContent = active.length ? `Generating (${active.length})` : '';
}
async function updateEngine() {
  const st = await api('GET', '/status');
  const p = $('#engine-pill');
  const s = S.settings.backend;
  if (s === 'sdcpp') { p.textContent = st.engine.ok ? 'Engine ready' : 'Engine not installed'; p.className = 'pill ' + (st.engine.ok ? 'ok' : 'bad'); }
  else { p.textContent = 'Backend: ' + s; p.className = 'pill'; }
}

// ---------- shared widgets ----------
export function modelSelect(kind, value, { empty = '(none)', onchange } = {}) {
  const list = S.models[kind] || [];
  const sel = h('select', { onchange }, h('option', { value: '' }, list.length ? empty : `${empty} - none installed`), list.map((m) => h('option', { value: m.name }, `${m.name}  ·  ${fmtMB(m.sizeMB)}`)));
  sel.value = value || '';
  return sel;
}
export function progressBlock(job) {
  return h('div', { class: 'card' }, h('div', { style: 'margin-bottom:8px;font-size:13px' }, job.message || job.status), h('div', { class: 'progress' }, h('div', { style: `width:${Math.round((job.progress || 0) * 100)}%` })),
    h('div', { style: 'margin-top:8px' }, h('button', { class: 'b sm', onclick: () => api('POST', '/jobs/cancel', { id: job.id }) }, 'Cancel')));
}
export function openLightbox(rec, actions = {}) {
  const lb = $('#lightbox');
  lb.innerHTML = '';
  const kv = [['Prompt', rec.prompt], ['Negative', rec.negative], ['Model', rec.model], ['Seed', rec.seed], ['Size', `${rec.width}x${rec.height}`], ['Steps / CFG', `${rec.steps} / ${rec.cfg}`], ['Sampler', rec.sampler], ['Mode', rec.mode], ['Backend', rec.backend], ['Time', rec.durationSec != null ? rec.durationSec + 's' : ''], ['LoRAs', (rec.loras || []).map((l) => `${l.name}:${l.weight}`).join(', ')]].filter((x) => x[1] !== '' && x[1] != null);
  lb.append(h('img', { src: imgUrl(rec), onclick: (e) => e.stopPropagation() }),
    h('div', { class: 'info', onclick: (e) => e.stopPropagation() },
      h('div', { class: 'kv' }, kv.map(([k, v]) => [h('div', {}, k), h('div', {}, String(v))])),
      h('div', { class: 'row', style: 'margin-top:14px;flex-wrap:wrap' },
        h('button', { class: 'b sm', onclick: () => { S.draft = { ...rec }; lb.classList.add('hidden'); go('create'); } }, 'Reuse settings'),
        h('button', { class: 'b sm', onclick: () => { S.draft = { ...rec, seed: rec.seed }; S.draft.keepSeed = true; lb.classList.add('hidden'); go('create'); } }, 'Reuse + seed'),
        h('button', { class: 'b sm', onclick: () => { lb.classList.add('hidden'); go('edit', { fromUrl: imgUrl(rec), prompt: rec.prompt }); } }, 'Edit'),
        h('button', { class: 'b sm', onclick: () => { lb.classList.add('hidden'); go('create', { upscale: imgUrl(rec) }); } }, 'Upscale'),
        h('button', { class: 'b sm', onclick: async () => { if (window.tsuki) { const p = await window.tsuki.saveImage(imgUrl(rec), rec.file); if (p) toast('Saved ' + p); } else { const a = h('a', { href: imgUrl(rec), download: rec.file }); a.click(); } } }, 'Save as'),
        actions.onDelete && h('button', { class: 'b sm danger', onclick: () => { actions.onDelete(); lb.classList.add('hidden'); } }, 'Delete'))));
  lb.classList.remove('hidden');
  lb.onclick = () => lb.classList.add('hidden');
}

// ---------- Mature content helpers ----------
const RATING_OPTS = [['sfw', 'SFW'], ['mature', 'Mature'], ['suggestive', 'Suggestive'], ['glamour', 'Glamour photography'], ['boudoir', 'Boudoir photography'], ['artistic_nudity', 'Artistic nudity'], ['nsfw', 'NSFW asset classification']];
const field = (lbl, el) => h('div', {}, h('label', {}, lbl), el);
const blurClass = (rec) => (rec.collection === 'mature' && S.settings.adult.visibility !== 'visible' ? 'blur' : '');
function ratingBlock(st, draw) {
  const a = S.settings.adult;
  const sel = Object.assign(h('select', { onchange: (e) => { st.rating = e.target.value; draw(); } }, RATING_OPTS.map(([v, t]) => h('option', { value: v }, t))), { value: st.rating });
  const out = [field('Rating of this generation', sel)];
  if (st.rating === 'sfw') { out.push(h('div', { class: 'hint' }, 'SFW images go to the normal History.')); return h('div', {}, out); }
  const ch = S.characters.find((c) => c.id === st.characterId);
  const be = S.settings.backend;
  const notes = [];
  if (!a.confirmed) notes.push('Needs age confirmation: Settings > Mature content.');
  if (!ch) notes.push('Needs an adult original character: pick one below (age 18+, marked fictional).');
  else if (!(Number(ch.age) >= 18) || !ch.fictional) notes.push(`Character "${ch.name}" must be 18+ and marked fictional.`);
  if (be === 'openai') notes.push('The OpenAI-compatible API is blocked for this content by this app because of provider policy.');
  out.push(h('div', { class: 'hint', style: 'color:var(--accent)' }, `This image will be saved in the private Mature collection, not in History. ${notes.join(' ')}`));
  out.push(h('div', { class: 'hint' }, 'The app does not check what a model can draw. It only enforces its own safeguards. Whether the model produces this category depends on the model you chose.'));
  if (st.init || st.controlnet.image) out.push(h('label', { style: 'display:flex;gap:8px;align-items:center;color:var(--text)' }, Object.assign(h('input', { type: 'checkbox', onchange: (e) => (st.attestOriginal = e.target.checked) }), { checked: st.attestOriginal }), 'Input images are original fictional or synthetic, not photos of a real person'));
  if (be === 'comfyui' || be === 'a1111') out.push(h('label', { style: 'display:flex;gap:8px;align-items:center;color:var(--text)' }, Object.assign(h('input', { type: 'checkbox', onchange: (e) => (st.allowRemote = e.target.checked) }), { checked: st.allowRemote }), 'If this backend is remote, I allow sending this request to it'));
  return h('div', {}, out);
}

// ---------- Create ----------
let createState = null;
let appliedFor = '';
function defaultsFrom(rec) {
  const d = S.settings.defaults;
  return { mode: 'txt2img', prompt: '', negative: '', model: '', vae: '', width: d.width, height: d.height, steps: d.steps, cfg: d.cfg, sampler: d.sampler, seed: -1, batch: 1, strength: 0.7, loras: [], clipSkip: 0, characterId: '', rating: 'sfw', attestOriginal: false, allowRemote: false, controlnet: { model: '', strength: 0.9, image: '' }, components: {}, upscaleModel: '', init: '', ...rec };
}

function renderCreate(root, extra) {
  const hw = S.hw?.recommendation;
  if (!createState || S.draft) { createState = defaultsFrom(S.draft || createState || {}); if (S.draft && !S.draft.keepSeed) createState.seed = -1; S.draft = null; }
  const st = createState;
  if (!st.model) st.model = bestCheckpoint();
  if (extra?.upscale) { st.mode = 'upscale'; fetch(extra.upscale).then((r) => r.blob()).then(fileToDataUrl).then((d) => { st.init = d; draw(); }); }
  const isFlux = () => (S.models.checkpoints.find((m) => m.name === st.model)?.family === 'flux');
  const side = h('div', { class: 'side' });
  const stage = h('div', { class: 'stage' });
  root.append(side, stage);
  const bind = (key, el, num) => { el.addEventListener('input', () => { st[key] = num ? Number(el.value) : el.value; }); return el; };

  function draw() {
    side.innerHTML = '';
    side.append(
      h('h2', {}, 'Create'), h('p', { class: 'sub' }, 'Text to image, image to image, upscale.'),
      h('div', { class: 'seg' }, [['txt2img', 'Text'], ['img2img', 'Image'], ['upscale', 'Upscale']].map(([m, t]) => h('button', { class: st.mode === m ? 'on' : '', onclick: () => { st.mode = m; draw(); } }, t))),
    );
    if (st.mode !== 'upscale') {
      side.append(
        field('Prompt', bind('prompt', h('textarea', { placeholder: 'Describe the image' }, st.prompt))),
        field('Negative prompt', bind('negative', h('textarea', { style: 'min-height:54px', placeholder: 'What to avoid (not used by FLUX)' }, st.negative))),
        field('Model', bind('model', (() => { const s = modelSelect('checkpoints', st.model, { empty: S.settings.backend === 'sdcpp' ? 'Select a model' : '(backend default)', onchange: (e) => { st.model = e.target.value; draw(); } }); return s; })())),
      );
      if (S.settings.backend !== 'sdcpp') side.append(h('div', { class: 'hint' }, 'Remote backend: type the checkpoint name exactly as the server lists it.'), bind('model', h('input', { value: st.model, placeholder: 'checkpoint name on the server' })));
      if (st.mode === 'img2img') side.append(imageField('Input image', st.init, (d) => { st.init = d; draw(); }), field(`Strength ${st.strength}`, bind('strength', h('input', { type: 'range', min: 0.05, max: 1, step: 0.05, value: st.strength, oninput: (e) => { e.target.previousSibling.textContent = `Strength ${e.target.value}`; } }), true)));
      side.append(h('h3', {}, 'Size'),
        h('div', { class: 'row' }, field('Preset', h('select', { onchange: (e) => { const p = SIZES.find((s) => s[0] === e.target.value); if (p) { st.width = p[1]; st.height = p[2]; draw(); } } }, h('option', {}, 'Custom'), SIZES.map((s) => h('option', { value: s[0], ...(s[1] === st.width && s[2] === st.height ? { selected: true } : {}) }, s[0])))),
          field('Width', bind('width', h('input', { type: 'number', step: 64, value: st.width }), true)), field('Height', bind('height', h('input', { type: 'number', step: 64, value: st.height }), true))),
        hw && Math.max(st.width, st.height) > hw.maxSide ? h('div', { class: 'hint', style: 'color:var(--accent)' }, `Your hardware (${hw.tier}) is comfortable up to ${hw.maxSide}px. Larger sizes may run out of memory.`) : null,
        h('h3', {}, 'Sampling'),
        h('div', { class: 'row' }, field('Steps', bind('steps', h('input', { type: 'number', min: 1, max: 150, value: st.steps }), true)), field('CFG', bind('cfg', h('input', { type: 'number', step: 0.5, value: st.cfg }), true)), field('Batch', bind('batch', h('input', { type: 'number', min: 1, max: 64, value: st.batch }), true))),
        field('Sampler', bind('sampler', Object.assign(h('select', {}, SAMPLERS.map((s) => h('option', {}, s))), { value: st.sampler }))),
        st.qualityWhy ? h('div', { class: 'hint', style: 'margin-top:6px' }, st.qualityWhy, ' ', h('button', { class: 'b sm', style: 'margin-left:4px', onclick: async () => { const s = await suggestForModel(st.model); if (s) applySuggestion(st, s, draw); } }, 'Use recommended')) : null,
        h('label', {}, 'Seed (-1 = random)'),
        h('div', { class: 'row' }, bind('seed', h('input', { type: 'number', value: st.seed }), true), h('button', { class: 'b fix', title: 'Random seed', onclick: () => { st.seed = -1; draw(); } }, 'Random'), h('button', { class: 'b fix', title: 'Use last seed', onclick: () => { const last = [...S.jobs.values()].filter((j) => j.results?.length).sort((a, b) => b.created - a.created)[0]; if (last) { st.seed = last.results[0].seed; draw(); } } }, 'Last')),
        h('h3', {}, 'LoRA'),
        loraBlock(st, draw),
        h('h3', {}, 'ControlNet'),
        controlBlock(st, draw),
        S.settings.backend === 'comfyui' && S.workflows?.length ? field('ComfyUI workflow (optional)', Object.assign(h('select', { onchange: (e) => { st.workflow = e.target.value; } }, h('option', { value: '' }, 'App default graph'), S.workflows.map((w) => h('option', { value: w.id }, w.id))), { value: st.workflow || '' })) : null,
        h('h3', {}, 'Content rating'),
        ratingBlock(st, draw),
        h('h3', {}, 'Character'),
        field('Keep a character consistent', Object.assign(h('select', { onchange: (e) => { st.characterId = e.target.value; } }, h('option', { value: '' }, 'None'), S.characters.map((c) => h('option', { value: c.id }, c.name))), { value: st.characterId })),
        h('details', { style: 'margin-top:12px' }, h('summary', { style: 'cursor:pointer;color:var(--dim)' }, 'Advanced'),
          field('VAE', bind('vae', modelSelect('vae', st.vae, { onchange: (e) => { st.vae = e.target.value; } }))),
          field('CLIP skip (0 = default)', bind('clipSkip', h('input', { type: 'number', min: 0, max: 12, value: st.clipSkip }), true)),
          isFlux() ? h('div', {}, h('div', { class: 'hint' }, 'FLUX components'), field('CLIP-L', compSel('clip_l')), field('T5-XXL', compSel('t5xxl')), field('VAE (above)', h('span', {}))) : null),
        presetBlock(st, draw));
    } else {
      side.append(imageField('Image to upscale', st.init, (d) => { st.init = d; draw(); }), field('Upscaler model', bind('upscaleModel', modelSelect('upscalers', st.upscaleModel, { empty: 'Select upscaler', onchange: (e) => { st.upscaleModel = e.target.value; } }))),
        S.settings.backend === 'a1111' ? h('div', { class: 'hint' }, 'For A1111 enter the upscaler name, e.g. R-ESRGAN 4x+') : null);
    }
    side.append(h('div', { class: 'genbar' }, h('button', { class: 'b primary', style: 'width:100%;padding:12px', onclick: submit }, st.mode === 'upscale' ? 'Upscale' : 'Generate')));
    if (st.mode !== 'upscale' && st.model && appliedFor !== st.model) {
      appliedFor = st.model;
      suggestForModel(st.model).then((s) => applySuggestion(st, s, draw));
    }
  }
  function compSel(k) { const s = modelSelect('encoders', st.components[k], { empty: 'Select file', onchange: (e) => { st.components[k] = e.target.value; } }); return s; }

  async function submit() {
    try {
      const body = { ...st, components: st.components };
      if (st.mode === 'img2img' && !st.init) throw new Error('Pick an input image first');
      if (!st.controlnet.model || !st.controlnet.image) delete body.controlnet;
      if (st.mode === 'upscale') { body.upscaleModel = st.upscaleModel; }
      const j = await api('POST', '/generate', body);
      S.jobs.set(j.id, j);
      drawStage();
    } catch (e) { toast(e.message, true); }
  }

  function drawStage() {
    stage.innerHTML = '';
    const jobs = [...S.jobs.values()].sort((a, b) => b.created - a.created);
    if (!jobs.length) {
      if (!(S.models.checkpoints || []).length) { stage.append(setupBlock()); return; }
      stage.append(h('div', { class: 'empty' }, h('div', { class: 'moon' }, '☾'), h('h2', {}, 'Nothing yet'), h('p', {}, 'Write a prompt and press Generate.'))); return;
    }
    for (const j of jobs.slice(0, 8)) {
      const blk = h('div', {}, h('div', { class: 'hint', style: 'margin:0 0 6px' }, `${j.request.mode} · ${(j.request.prompt || '').slice(0, 90)}`));
      if (j.status === 'running' || j.status === 'queued') blk.append(progressBlock(j));
      else if (j.status === 'error') blk.append(h('div', { class: 'card', style: 'color:var(--err)' }, j.error));
      else if (j.status === 'cancelled') blk.append(h('div', { class: 'card' }, 'Cancelled'));
      if (j.results?.length) blk.append(h('div', { class: 'results' }, j.results.map((r) => h('div', { class: 'thumb', style: 'aspect-ratio:auto', onclick: () => openLightbox(r) }, h('img', { src: imgUrl(r), class: blurClass(r), style: 'height:auto' }), h('div', { class: 'meta' }, `seed ${r.seed}`)))));
      stage.append(blk);
    }
  }
  const sub = (kind) => { if (S.view !== 'create') return; if (kind === 'models') draw(); else drawStage(); };
  S.listeners.add(sub); root._cleanup = () => S.listeners.delete(sub);
  draw(); drawStage();
}

// First run: install a model that is worth judging the app by, without asking the person to hunt for one.
function setupBlock() {
  const running = [...S.tasks.values()].filter((t) => t.status === 'running');
  const info = S.setup || {};
  const item = info.starter;
  const where = info.tier === 'cpu' ? 'this computer (no usable GPU found, so a small CPU model)' : `your GPU (${fmtMB(info.vramMB || 0)} VRAM)`;
  return h('div', { class: 'card', style: 'max-width:620px' },
    h('h2', { style: 'color:var(--text);margin:0 0 8px' }, 'Setting up a model'),
    item ? h('p', {}, `The app is fetching ${item.title} for ${where}. This is the part that decides whether the images look good: the small starter model older builds used was the reason they looked rough.`) : h('p', {}, 'No model is installed yet.'),
    item && item.note ? h('div', { class: 'hint' }, item.note) : null,
    ...running.map((t) => h('div', { style: 'margin-top:12px' }, h('div', {}, t.title), h('div', { class: 'progress', style: 'margin-top:6px' }, h('div', { style: `width:${t.total ? Math.round((t.done / t.total) * 100) : 3}%` })), h('div', { class: 'hint' }, t.total ? `${fmtMB(Math.round(t.done / 1048576))} / ${fmtMB(Math.round(t.total / 1048576))}` : 'Starting...'))),
    !running.length ? h('div', { style: 'margin-top:12px' }, h('button', { class: 'b primary', onclick: async () => { try { const r = await api('POST', '/setup/auto', {}); toast(r.skipped ? 'A model is already installed' : `Downloading ${r.item.title}`); await refresh(['models']); drawStage(); } catch (e) { toast(e.message, true); } } }, item ? `Download (${fmtMB(item.sizeMB)})` : 'Download a model'), ' ', h('button', { class: 'b sm', onclick: () => go('models') }, 'Pick another model')) : null,
    h('div', { class: 'hint', style: 'margin-top:12px' }, 'Everything is local. Models are stored in your models folder and can be deleted from the Models tab.'));
}

function imageField(lbl, value, set) {
  return h('div', {}, h('label', {}, lbl), value ? h('img', { src: value, style: 'max-width:100%;max-height:150px;border-radius:8px;display:block;margin-bottom:6px' }) : null,
    h('button', { class: 'b sm', onclick: () => pickImage(set) }, value ? 'Change image' : 'Choose image'));
}
function loraBlock(st, draw) {
  const list = S.models.loras || [];
  return h('div', {}, h('div', { class: 'chips' }, st.loras.map((l, i) => h('span', { class: 'chip' }, l.name, h('input', { type: 'number', step: 0.1, value: l.weight, style: 'width:60px;padding:2px 4px', oninput: (e) => (l.weight = Number(e.target.value)) }), h('b', { onclick: () => { st.loras.splice(i, 1); draw(); } }, '×')))),
    list.length ? h('select', { style: 'margin-top:8px', onchange: (e) => { if (e.target.value) { st.loras.push({ name: e.target.value, weight: 0.8 }); draw(); } } }, h('option', { value: '' }, 'Add LoRA...'), list.map((m) => h('option', { value: m.name }, `${m.name} (${m.family})`))) : h('div', { class: 'hint' }, 'No LoRAs yet. Import some in Models.'));
}
function controlBlock(st, draw) {
  return h('div', {}, h('label', {}, 'Model'), modelSelect('controlnet', st.controlnet.model, { empty: 'Off', onchange: (e) => { st.controlnet.model = e.target.value; draw(); } }),
    st.controlnet.model ? h('div', {}, imageField('Control image (edge map, pose, depth)', st.controlnet.image, (d) => { st.controlnet.image = d; draw(); }), h('label', {}, `Strength ${st.controlnet.strength}`), h('input', { type: 'range', min: 0, max: 2, step: 0.05, value: st.controlnet.strength, oninput: (e) => { st.controlnet.strength = Number(e.target.value); e.target.previousSibling.textContent = `Strength ${e.target.value}`; } })) : null);
}
function presetBlock(st, draw) {
  return h('div', {}, h('h3', {}, 'Presets'), h('div', { class: 'row' },
    Object.assign(h('select', { id: 'preset-sel' }, h('option', { value: '' }, 'Load preset...'), S.presets.map((p) => h('option', { value: p.id }, p.name))), {}),
    h('button', { class: 'b fix sm', onclick: () => { const p = S.presets.find((x) => x.id === $('#preset-sel').value); if (p) { Object.assign(st, structuredClone(p.data)); draw(); } } }, 'Load'),
    h('button', { class: 'b fix sm', onclick: async () => { const name = prompt('Preset name'); if (!name) return; const { init, controlnet, ...data } = st; await api('POST', '/presets', { name, data }); await refresh(['presets']); draw(); toast('Preset saved'); } }, 'Save')));
}

// ---------- History ----------
async function renderGallery(root) {
  const page = h('div', { class: 'page' });
  root.append(page);
  let q = '', fav = false, tab = 'public', rf = '';
  async function load() {
    let recs = [];
    grid.innerHTML = '';
    if (tab === 'mature') {
      try { recs = await api('GET', `/mature?rating=${rf}`); if (q) recs = recs.filter((r) => (r.prompt || '').toLowerCase().includes(q.toLowerCase())); }
      catch (e) { grid.append(h('div', { class: 'empty', style: 'grid-column:1/-1;padding:60px 0' }, e.message, h('div', { class: 'hint' }, 'Settings > Mature content'))); return; }
    } else recs = await api('GET', `/history?q=${encodeURIComponent(q)}&favorite=${fav ? 1 : 0}`);
    if (!recs.length) grid.append(h('div', { class: 'empty', style: 'grid-column:1/-1;padding:60px 0' }, 'No images yet.'));
    const hidden = tab === 'mature' && S.settings.adult.visibility === 'hidden';
    for (const r of recs) grid.append(h('div', { class: 'thumb', onclick: () => openLightbox(r, { onDelete: async () => { await api('DELETE', tab === 'mature' ? `/mature?id=${r.id}` : `/history?id=${r.id}`); load(); } }) }, hidden ? h('div', { class: 'empty', style: 'padding:40px 0' }, 'Hidden') : h('img', { src: imgUrl(r), class: blurClass(r), loading: 'lazy' }),
      h('div', { class: 'meta' }, (r.prompt || '').slice(0, 80)),
      tab === 'public' ? h('button', { class: 'b sm', style: 'position:absolute;top:6px;right:6px;padding:2px 7px', onclick: async (e) => { e.stopPropagation(); await api('PATCH', `/history?id=${r.id}`, { favorite: !r.favorite }); load(); } }, r.favorite ? '★' : '☆') : h('span', { class: 'tag', style: 'position:absolute;top:6px;right:6px' }, r.rating)));
  }
  const grid = h('div', { class: 'grid' });
  const tabs = h('div', { class: 'row', style: 'max-width:520px;margin-bottom:10px' }, ['public', 'mature'].map((t) => h('button', { class: 'b sm', onclick: () => { tab = t; $$('button', tabs).forEach((b) => b.classList.toggle('primary', b.dataset.t === tab)); rfSel.style.display = tab === 'mature' ? '' : 'none'; load(); }, 'data-t': t }, t === 'public' ? 'Public history' : 'Mature (private)')));
  const rfSel = Object.assign(h('select', { style: 'display:none', onchange: (e) => { rf = e.target.value; load(); } }, h('option', { value: '' }, 'All ratings'), RATING_OPTS.slice(1).map(([v, t]) => h('option', { value: v }, t))), { value: '' });
  tabs.append(rfSel);
  page.append(h('h2', {}, 'History'), h('p', { class: 'sub' }, 'Every image keeps its full settings. Open one to reuse its seed and parameters. Mature images are kept separately and never appear in the public history.'), tabs,
    h('div', { class: 'row', style: 'max-width:520px;margin-bottom:14px' }, h('input', { placeholder: 'Search prompts...', oninput: (e) => { q = e.target.value; load(); } }), h('button', { class: 'b fix', onclick: (e) => { fav = !fav; e.target.textContent = fav ? '★ Favorites' : '☆ Favorites'; load(); } }, '☆ Favorites')), grid);
  load();
}

// ---------- Characters ----------
function renderCharacters(root) {
  const page = h('div', { class: 'page' });
  root.append(page);
  function draw(editing) {
    page.innerHTML = '';
    page.append(h('h2', {}, 'Characters'), h('p', { class: 'sub' }, 'A character locks a description, LoRAs, a seed and an optional reference image, then applies them to every generation you pick it for.'));
    const c = editing || { name: '', prompt: '', negative: '', loras: [], seed: -1, lockSeed: false, useReference: false, referenceStrength: 0.75, referenceImage: '', model: '', age: '', fictional: false, basedOnRealPerson: false };
    const f = (l, el) => h('div', {}, h('label', {}, l), el);
    page.append(h('div', { class: 'card', style: 'max-width:620px;margin-bottom:20px' },
      f('Name', Object.assign(h('input', { oninput: (e) => (c.name = e.target.value) }), { value: c.name })),
      h('div', { class: 'row' }, f('Age (adult characters only, 18+)', Object.assign(h('input', { type: 'number', min: 18, placeholder: 'required for Mature ratings', oninput: (e) => (c.age = e.target.value === '' ? '' : Number(e.target.value)) }), { value: c.age })),
        h('label', { style: 'display:flex;gap:8px;align-items:center;margin-top:20px;color:var(--text)' }, Object.assign(h('input', { type: 'checkbox', onchange: (e) => (c.fictional = e.target.checked) }), { checked: c.fictional }), 'Original fictional character, not a real person')),
      f('Fixed description (appearance, outfit, style)', Object.assign(h('textarea', { oninput: (e) => (c.prompt = e.target.value) }), { value: c.prompt })),
      f('Fixed negative prompt', Object.assign(h('textarea', { style: 'min-height:50px', oninput: (e) => (c.negative = e.target.value) }), { value: c.negative })),
      f('Preferred model (optional)', modelSelect('checkpoints', c.model, { onchange: (e) => (c.model = e.target.value) })),
      h('label', {}, 'LoRAs'), loraBlock(c, () => draw(c)),
      h('div', { class: 'row', style: 'margin-top:10px' }, f('Seed', Object.assign(h('input', { type: 'number', oninput: (e) => (c.seed = Number(e.target.value)) }), { value: c.seed })), h('label', { style: 'display:flex;gap:8px;align-items:center;margin-top:20px;color:var(--text)' }, Object.assign(h('input', { type: 'checkbox', onchange: (e) => (c.lockSeed = e.target.checked) }), { checked: c.lockSeed }), 'Lock seed')),
      h('div', { style: 'margin-top:10px' }, imageField('Reference image', c.referenceImage, (d) => { c.referenceImage = d; draw(c); })),
      h('label', { style: 'display:flex;gap:8px;align-items:center;color:var(--text)' }, Object.assign(h('input', { type: 'checkbox', onchange: (e) => (c.useReference = e.target.checked) }), { checked: c.useReference }), 'Use the reference as an image-to-image start (text mode)'),
      h('div', { class: 'hint' }, 'Honest note: consistency comes from the locked description, LoRA and seed. The reference works as a light image-to-image start, not as face transfer. Train or import a character LoRA for the strongest effect.'),
      h('div', { style: 'margin-top:14px' }, h('button', { class: 'b primary', onclick: async () => { try { await api('POST', '/characters', c); await refresh(['characters']); toast('Saved'); draw(); } catch (e) { toast(e.message, true); } } }, 'Save character'))));
    page.append(h('div', { class: 'grid' }, S.characters.map((ch) => h('div', { class: 'card' }, ch.referenceImage ? h('img', { src: ch.referenceImage, style: 'width:100%;height:150px;object-fit:cover;border-radius:8px;margin-bottom:8px' }) : null, h('b', {}, ch.name), h('span', { class: 'tag' }, Number(ch.age) >= 18 && ch.fictional ? `adult OC, ${ch.age}` : 'not adult-verified'), h('div', { class: 'hint' }, (ch.prompt || '').slice(0, 100)),
      h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'b sm', onclick: () => draw(structuredClone(ch)) }, 'Edit'), h('button', { class: 'b sm danger', onclick: async () => { await api('DELETE', `/characters?id=${ch.id}`); await refresh(['characters']); draw(); } }, 'Delete'))))));
  }
  draw();
}

// ---------- Models ----------
const KINDS_ALL = ['checkpoints', 'loras', 'controlnet', 'ipadapter', 'vae', 'encoders', 'upscalers', 'embeddings'];
function inspectView(i) {
  if (!i) return h('div', { class: 'hint' }, 'Not inspected');
  const row = (k, v) => (v == null || v === '' ? null : h('div', { style: 'display:flex;gap:8px' }, h('span', { style: 'color:var(--dim);min-width:110px' }, k), h('span', {}, v)));
  const caps = Object.entries(i.capabilities || {}).map(([k, c]) => `${k}: ${c.status}${c.note ? ' (' + c.note + ')' : ''}`);
  const hw = i.hardware;
  return h('div', { style: 'font-size:12px;line-height:1.5' },
    row('Detected', `${i.kind}${i.label ? ' · ' + i.label : ''}${i.family && !i.label ? ' · ' + i.family : ''} (${i.confidence} confidence, rule ${i.rule || 'none'})`),
    row('Lineage', i.lineage ? `${i.lineage.tags.join(', ')} (${i.lineage.evidence})` : null),
    row('Format', `${i.format}${i.gguf ? ' · ' + i.gguf.quantization : ' · ' + i.dtype}${i.params ? ' · ' + (i.params / 1e9).toFixed(2) + 'B params' : ''}`),
    row('Details', Object.entries(i.details || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join('/') : v}`).join(' | ')),
    row('Needs', (i.dependencies || []).map((d) => `${d.need}${d.required ? '' : ' (optional)'}`).join('; ')),
    row('Suggested', i.recommended ? `steps ${i.recommended.steps.join('-')}, CFG ${i.recommended.cfg.join('-')}, ${i.recommended.size}px, ${i.recommended.sampler}${i.recommended.clipSkip ? ', CLIP skip ' + i.recommended.clipSkip : ''}` : null),
    i.recommended?.notes?.length ? h('div', { class: 'hint', style: 'margin:2px 0 2px 118px' }, i.recommended.notes.join(' ')) : null,
    row('This computer', hw ? `${hw.verdict}: ${hw.where} (est. ${hw.estimateVramGB} GB VRAM / ${hw.estimateRamGB} GB RAM)` : null),
    row('License', i.license || 'not stated in the file. Check the model page.'),
    row('Active backend', caps.join(' | ')));
}
function modelInfoCell(kind, m, redraw) {
  const i = m.info || {};
  const md = Object.entries(i.metadata || {}).map(([k, v]) => `${k.replace(/^(modelspec|ss)[._]/, '')}: ${v}`).join(' | ');
  const cs = i.contentSupport || { status: 'unknown', tags: [] };
  return h('div', { style: 'font-size:12px;max-width:340px' },
    h('div', {}, i.license ? `License: ${i.license}` : 'License: not known (check the model page)'),
    md ? h('div', { class: 'hint', style: 'margin:2px 0' }, md) : null,
    h('div', { class: 'hint', style: 'margin:2px 0' }, cs.status === 'unknown' ? 'Content categories: not verified by this app' : `Content categories (declared by you): ${cs.tags.join(', ')}`),
    m.info?.inspect ? h('details', {}, h('summary', { style: 'cursor:pointer;color:var(--dim)' }, 'Detected details'), inspectView(m.info.inspect)) : null,
    m.info?.source2?.from ? h('div', { class: 'hint', style: 'margin:2px 0' }, `Source: ${m.info.source2.from}${m.info.source2.modelName ? ' · ' + m.info.source2.modelName : ''}${m.info.source2.repo ? ' · ' + m.info.source2.repo : ''}`) : null,
    h('button', { class: 'b sm', onclick: async () => { const t = prompt('Content categories this model supports, comma separated (your own note, the app does not verify it). Empty clears it.', cs.tags.join(', ')); if (t === null) return; await api('POST', '/models/note', { name: m.name, tags: t.split(',').map((x) => x.trim()).filter(Boolean) }); await refresh(['models']); redraw(); } }, 'Edit note'));
}
function renderModels(root) {
  const page = h('div', { class: 'page' });
  root.append(page);
  const sub = (k) => { if (S.view === 'models' && (k === 'models' || k === 'task')) draw(); };
  S.listeners.add(sub); root._cleanup = () => S.listeners.delete(sub);
  let hfResults = [], hfFiles = [], hfRepo = '', hfKind = 'auto', inspected = null, civ = [], wfs = [];
  function draw() {
    page.innerHTML = '';
    const tasks = [...S.tasks.values()].filter((t) => t.status === 'running').map((t) => h('div', { class: 'card', style: 'margin-bottom:8px' }, t.title, h('div', { class: 'progress', style: 'margin-top:6px' }, h('div', { style: `width:${t.total ? Math.round((t.done / t.total) * 100) : 5}%` })), h('div', { class: 'hint' }, t.total ? `${fmtMB(Math.round(t.done / 1048576))} / ${fmtMB(Math.round(t.total / 1048576))}` : 'Starting...')));
    page.append(h('h2', {}, 'Models'), h('p', { class: 'sub' }, `Stored in ${S.status?.modelsDir || ''}. Models come from your disk or Hugging Face. Check each model's license before use.`), ...tasks);
    const kinds = ['checkpoints', 'loras', 'controlnet', 'ipadapter', 'vae', 'encoders', 'upscalers', 'embeddings'];
    for (const k of kinds) {
      const list = S.models[k] || [];
      page.append(h('h3', {}, `${k} (${list.length})`));
      if (list.length) page.append(h('table', {}, h('tr', {}, ['Name', 'Family', 'Quant', 'Size', 'Info', ''].map((t) => h('th', {}, t))), list.map((m) => h('tr', {}, h('td', {}, m.name), h('td', {}, m.family ? h('span', { class: 'tag ' + m.family }, m.family) : ''), h('td', {}, m.quant), h('td', {}, fmtMB(m.sizeMB)), h('td', {}, modelInfoCell(k, m, draw)), h('td', {}, h('button', { class: 'b sm danger', onclick: async () => { if (confirm('Delete ' + m.name + '?')) { try { await api('DELETE', `/models?kind=${k}&name=${encodeURIComponent(m.name)}`); await refresh(['models']); draw(); } catch (e) { toast(e.message, true); } } } }, 'Delete'))))));
    }
    page.append(h('h3', {}, 'Import'), h('div', { class: 'card' },
      h('div', { class: 'row' }, h('div', {}, h('label', {}, 'Local file path'), h('input', { id: 'imp-path', placeholder: 'C:\\Models\\my-model.safetensors' })), h('div', { class: 'fix', style: 'width:150px' }, h('label', {}, 'Type'), kindSel('imp-kind')), h('div', { class: 'fix', style: 'width:120px' }, h('label', {}, 'Mode'), h('select', { id: 'imp-mode' }, h('option', { value: 'copy' }, 'Copy'), h('option', { value: 'link' }, 'Link (no copy)'))),
        h('button', { class: 'b fix', onclick: async () => { try { const r = await api('POST', '/models/import', { path: $('#imp-path').value.trim(), kind: $('#imp-kind').value, mode: $('#imp-mode').value }); await refresh(['models']); draw(); toast(`Imported as ${r.kind}${r.family ? ' (' + r.family + ')' : ''}${r.warning ? '. ' + r.warning : ''}`); } catch (e) { toast(e.message, true); } } }, 'Import'),
        window.tsuki ? h('button', { class: 'b fix', onclick: async () => { const p = await window.tsuki.pickFile({ filters: [{ name: 'Models', extensions: ['safetensors', 'gguf', 'sft'] }] }); if (p) $('#imp-path').value = p; } }, 'Browse') : null)));
    page.append(h('h3', {}, 'Hugging Face'), h('div', { class: 'card' },
      h('div', { class: 'row' }, h('div', {}, h('label', {}, 'Search, or paste a repo / file URL'), h('input', { id: 'hf-q', placeholder: 'e.g. sdxl gguf, flux gguf, user/repo', onkeydown: (e) => e.key === 'Enter' && hfGo() })), h('div', { class: 'fix', style: 'width:150px' }, h('label', {}, 'Save as'), kindSel('hf-kind', hfKind)), h('button', { class: 'b fix', onclick: hfGo }, 'Search')),
      hfResults.length ? h('table', { style: 'margin-top:10px' }, hfResults.map((r) => h('tr', {}, h('td', {}, r.id, r.gated ? h('span', { class: 'tag' }, ' gated') : ''), h('td', {}, `${r.downloads} dl`), h('td', {}, h('button', { class: 'b sm', onclick: () => listFiles(r.id) }, 'Files'))))) : null,
      hfFiles.length ? h('div', {}, h('h3', {}, hfRepo), h('table', {}, hfFiles.map((f) => h('tr', {}, h('td', {}, f.path), h('td', {}, fmtMB(f.sizeMB)), h('td', {}, h('button', { class: 'b sm', onclick: async () => { try { inspected = { name: f.path, ...(await api('POST', '/models/inspect', { repo: hfRepo, file: f.path, sizeMB: f.sizeMB })) }; draw(); } catch (e) { toast(e.message, true); } } }, 'Inspect'), ' ', h('button', { class: 'b sm', onclick: async () => { try { await api('POST', '/models/hf', { repo: hfRepo, file: f.path, kind: $('#hf-kind').value }); toast('Download started'); } catch (e) { toast(e.message, true); } } }, 'Download')))))) : null));
    if (inspected) page.append(h('div', { class: 'card', style: 'margin-top:10px' }, h('b', {}, `Inspected without downloading: ${inspected.name}`), h('div', { class: 'hint' }, 'Only the file header was read.'), inspectView(inspected), h('button', { class: 'b sm', onclick: () => { inspected = null; draw(); } }, 'Close')));
    page.append(h('h3', {}, 'Civitai'), h('div', { class: 'card' },
      h('div', { class: 'hint' }, 'Uses Civitai\'s public API. Previews are never shown. Many files need a free Civitai API key (Settings). Only .safetensors and .gguf are imported. The file type is checked after download and its SHA-256 is verified against Civitai\'s hash.'),
      h('div', { class: 'row' }, h('div', {}, h('input', { id: 'cv-q', placeholder: 'Search Civitai, e.g. illustrious, flux lora', onkeydown: (e) => e.key === 'Enter' && cvGo() })),
        h('div', { class: 'fix', style: 'width:150px' }, Object.assign(h('select', { id: 'cv-type' }, h('option', { value: '' }, 'any type'), ['Checkpoint', 'LORA', 'LoCon', 'TextualInversion', 'VAE', 'Controlnet', 'Upscaler'].map((t) => h('option', {}, t))), { value: '' })),
        S.settings.adult.confirmed && S.settings.adult.visibility !== 'hidden' ? h('label', { class: 'fix', style: 'display:flex;gap:6px;align-items:center;color:var(--text);margin:0' }, h('input', { type: 'checkbox', id: 'cv-nsfw' }), 'include mature listings') : null,
        h('button', { class: 'b fix', onclick: cvGo }, 'Search')),
      civ.map((m) => h('div', { style: 'border-top:1px solid var(--line,#2a2a3a);padding:8px 0' }, h('b', {}, m.name), ' ', h('span', { class: 'tag' }, m.type), m.nsfw ? h('span', { class: 'tag' }, 'mature') : null, h('div', { class: 'hint' }, `by ${m.creator || '?'} · ${m.stats.downloads ?? 0} downloads · ${m.url}`),
        m.versions.slice(0, 3).map((v) => h('div', { style: 'margin:4px 0 0 10px;font-size:13px' }, `${v.name} · base: ${v.baseModel || '?'}`, v.trainedWords.length ? ` · trigger: ${v.trainedWords.slice(0, 3).join(', ')}` : '', v.files.map((f) => h('div', {}, `${f.name} (${fmtMB(f.sizeMB)}, ${f.format || '?'}${f.fp ? ' ' + f.fp : ''}) `, h('button', { class: 'b sm', disabled: !m.kind || v.earlyAccess, title: !m.kind ? 'This type is not supported by the app' : '', onclick: async () => { try { await api('POST', '/civitai/download', { modelId: m.id, versionId: v.id, fileId: f.id }); toast('Download started'); } catch (e) { toast(e.message, true); } } }, 'Download')))))))));
    page.append(h('h3', {}, 'ComfyUI workflows'), h('div', { class: 'card' },
      h('div', { class: 'hint' }, 'Import a workflow saved with "Save (API Format)". It runs on the ComfyUI backend. The app swaps in your prompt, negative prompt and seed and leaves the graph as you built it. Safeguards also read the workflow\'s own prompt text.'),
      h('div', { class: 'row' }, h('input', { id: 'wf-name', placeholder: 'Name' }), window.tsuki ? null : null, h('input', { id: 'wf-file', type: 'file', accept: '.json', style: 'max-width:240px' }), h('button', { class: 'b fix', onclick: async () => { try { const file = $('#wf-file').files[0]; if (!file) throw new Error('Choose a .json file'); const r = await api('POST', '/workflows', { name: $('#wf-name').value || file.name.replace(/\.json$/, ''), json: await file.text() }); toast(`Imported ${r.id}: ${r.analysis.nodeCount} nodes, ${r.analysis.models.length} models${r.analysis.problems.length ? '. ' + r.analysis.problems.join(' ') : ''}`); wfs = await api('GET', '/workflows'); draw(); } catch (e) { toast(e.message, true); } } }, 'Import')),
      wfs.map((w) => h('div', { class: 'row', style: 'margin-top:6px' }, h('span', {}, `${w.id} · ${w.nodeCount ?? '?'} nodes · ${w.canRun ? 'runnable' : 'cannot set seed/prompt'}`), h('button', { class: 'b sm', onclick: async () => { try { const r = await api('POST', '/workflows/check', { id: w.id }); toast(r.ok ? 'Server has every node and model this workflow uses' : `Missing on server: ${[...r.missingNodes, ...r.missingModels.map((m) => m.name)].join(', ')}`, !r.ok); } catch (e) { toast(e.message, true); } } }, 'Check on ComfyUI server'), h('button', { class: 'b sm danger', onclick: async () => { await api('DELETE', `/workflows?id=${w.id}`); wfs = await api('GET', '/workflows'); draw(); } }, 'Delete')))));
    page.append(h('h3', {}, 'Recommended downloads'), h('div', { class: 'grid', style: 'grid-template-columns:repeat(auto-fill,minmax(300px,1fr))' }, (S.catalog || []).map((c) => h('div', { class: 'card' }, h('b', {}, c.title), c.id === S.setup?.starter?.id ? h('span', { class: 'tag ok' }, ' picked for your PC') : null, h('div', { class: 'hint' }, `${c.kind} · ${fmtMB(c.sizeMB)} · ${c.license}${c.minVramMB ? ' · needs about ' + fmtMB(c.minVramMB) + ' VRAM' : ''}`), h('div', { style: 'margin:6px 0;font-size:13px' }, c.note), h('button', { class: 'b sm', onclick: async () => { try { await api('POST', '/models/catalog', { id: c.id }); toast('Download started'); } catch (e) { toast(e.message, true); } } }, 'Download')))));
  }
  const kindSel = (id, v) => Object.assign(h('select', { id }, ['auto', ...KINDS_ALL].map((k) => h('option', { value: k }, k === 'auto' ? 'auto-detect' : k))), { value: v || 'auto' });
  let hfKindDefault = 'auto';
  async function cvGo() { try { const q = new URLSearchParams({ q: $('#cv-q').value, type: $('#cv-type').value, nsfw: $('#cv-nsfw')?.checked ? '1' : '0' }); civ = await api('GET', `/civitai/search?${q}`); draw(); if (!civ.length) toast('No results'); } catch (e) { toast(e.message, true); } }
  api('GET', '/workflows').then((w) => { wfs = w; if (w.length) draw(); }).catch(() => {});
  async function hfGo() {
    const q = $('#hf-q').value.trim(); hfKind = $('#hf-kind').value;
    try {
      if (/huggingface\.co\/|^[\w.-]+\/[\w.-]+$/.test(q)) { await listFiles(q); }
      else { hfResults = await api('GET', `/hf/search?q=${encodeURIComponent(q)}`); hfFiles = []; draw(); $('#hf-q').value = q; }
    } catch (e) { toast(e.message, true); }
  }
  async function listFiles(r) { try { hfFiles = await api('GET', `/hf/files?repo=${encodeURIComponent(r)}`); hfRepo = r.replace(/^.*huggingface\.co\//, '').split('/').slice(0, 2).join('/'); draw(); } catch (e) { toast(e.message, true); } }
  draw();
}

// ---------- Settings ----------
function renderSettings(root) {
  const page = h('div', { class: 'page' });
  root.append(page);
  setTimeout(() => { const b = $('#mature-sec'); if (b) renderMatureSettings(b); }, 0);
  const s = S.settings;
  async function save(patch) { S.settings = await api('PUT', '/settings', patch); updateEngine(); toast('Saved'); }
  const f = (l, el) => h('div', {}, h('label', {}, l), el);
  const hw = S.hw;
  page.append(h('h2', {}, 'Settings'), h('p', { class: 'sub' }, 'Everything runs locally unless you point a backend at a remote server or an API.'),
    h('h3', {}, 'Detected hardware'),
    h('div', { class: 'card', style: 'max-width:640px' }, hw ? [h('div', { class: 'kv' }, [['CPU', `${hw.cpu.model} (${hw.cpu.threads} threads)`], ['RAM', fmtMB(hw.ramMB)], ['GPU', hw.gpus.length ? hw.gpus.map((g) => `${g.name}${g.vramMB ? ' ' + fmtMB(g.vramMB) : ''}`).join(', ') : 'none detected'], ['Plan', `${hw.recommendation.tier} · engine build ${hw.recommendation.sdcppVariant} · up to ${hw.recommendation.maxSide}px`], ['Memory flags', hw.recommendation.flags.join(' ') || 'none']].flatMap(([k, v]) => [h('div', {}, k), h('div', {}, v)])), h('ul', { style: 'color:var(--dim);margin:10px 0 0;padding-left:18px' }, hw.recommendation.advice.map((a) => h('li', {}, a)))] : 'Detecting...'),
    h('div', { id: 'mature-sec' }),
    h('h3', {}, 'Backend'),
    h('div', { class: 'card', style: 'max-width:640px' },
      f('Active backend', Object.assign(h('select', { onchange: (e) => save({ backend: e.target.value }).then(() => { $('#main').innerHTML = ''; go('settings'); }) }, [['sdcpp', 'Built-in engine (stable-diffusion.cpp)'], ['comfyui', 'ComfyUI (local or remote)'], ['a1111', 'AUTOMATIC1111 / Forge API'], ['openai', 'OpenAI-compatible API (optional)']].map(([v, t]) => h('option', { value: v }, t))), { value: s.backend })),
      s.backend === 'sdcpp' ? h('div', {}, h('div', { class: 'row', style: 'margin-top:10px' }, f('Engine binary (auto if empty)', Object.assign(h('input', { id: 's-bin' }), { value: s.sdcpp.bin })), f('Threads (0 = auto)', Object.assign(h('input', { id: 's-thr', type: 'number' }), { value: s.sdcpp.threads }))),
        f('Extra sd-cli arguments', Object.assign(h('input', { id: 's-extra', placeholder: 'e.g. --diffusion-fa' }), { value: s.sdcpp.extraArgs })),
        h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { class: 'b', onclick: () => api('POST', '/engine/install', {}).then(() => toast('Installing engine for your hardware...')).catch((e) => toast(e.message, true)) }, 'Install / update engine'), h('button', { class: 'b', onclick: () => save({ sdcpp: { bin: $('#s-bin').value, threads: Number($('#s-thr').value), extraArgs: $('#s-extra').value } }) }, 'Save'))) : null,
      s.backend === 'comfyui' ? h('div', {}, f('ComfyUI URL', Object.assign(h('input', { id: 'c-url' }), { value: s.comfyui.url })), f('Auth header (optional, "Header: value")', Object.assign(h('input', { id: 'c-auth', type: 'password' }), { value: s.comfyui.authHeader })), h('div', { class: 'hint' }, 'Checkpoint, LoRA and ControlNet names must match the files on that server.'), h('div', { style: 'margin-top:10px' }, h('button', { class: 'b', onclick: () => save({ comfyui: { url: $('#c-url').value, authHeader: $('#c-auth').value } }) }, 'Save'))) : null,
      s.backend === 'a1111' ? h('div', {}, f('API URL (start it with --api)', Object.assign(h('input', { id: 'a-url' }), { value: s.a1111.url })), f('Auth header (optional)', Object.assign(h('input', { id: 'a-auth', type: 'password' }), { value: s.a1111.authHeader })), h('div', { style: 'margin-top:10px' }, h('button', { class: 'b', onclick: () => save({ a1111: { url: $('#a-url').value, authHeader: $('#a-auth').value } }) }, 'Save'))) : null,
      s.backend === 'openai' ? h('div', {}, f('Base URL', Object.assign(h('input', { id: 'o-url' }), { value: s.openai.baseUrl })), f('API key', Object.assign(h('input', { id: 'o-key', type: 'password' }), { value: s.openai.apiKey })), f('Model', Object.assign(h('input', { id: 'o-model' }), { value: s.openai.model })), h('div', { class: 'hint' }, 'Optional. Your provider\'s own content rules apply to that backend.'), h('div', { style: 'margin-top:10px' }, h('button', { class: 'b', onclick: () => save({ openai: { baseUrl: $('#o-url').value, apiKey: $('#o-key').value, model: $('#o-model').value } }) }, 'Save'))) : null,
      h('div', { style: 'margin-top:12px' }, h('button', { class: 'b', onclick: async () => { const r = await api('POST', '/backend/test', {}); toast(r.message, !r.ok); } }, 'Test connection'))),
    h('h3', {}, 'Memory'), h('div', { class: 'card', style: 'max-width:640px' }, f('Low-VRAM mode', Object.assign(h('select', { onchange: (e) => save({ lowVram: e.target.value }) }, [['auto', 'Auto (from detected hardware)'], ['on', 'Always on (offload to RAM, tile VAE, text encoder on CPU)'], ['off', 'Off']].map(([v, t]) => h('option', { value: v }, t))), { value: s.lowVram }))),
    h('h3', {}, 'Storage and tokens'), h('div', { class: 'card', style: 'max-width:640px' },
      f('Models folder (empty = default)', Object.assign(h('input', { id: 'm-dir' }), { value: s.modelsDir })),
      f('Civitai API key (free, needed for many downloads)', Object.assign(h('input', { id: 'cv-tok', type: 'password' }), { value: s.civitaiToken })),
      f('Hugging Face token (only needed for gated models)', Object.assign(h('input', { id: 'hf-tok', type: 'password' }), { value: s.hfToken })),
      h('div', { style: 'margin-top:10px' }, h('button', { class: 'b', onclick: () => save({ modelsDir: $('#m-dir').value, hfToken: $('#hf-tok').value, civitaiToken: $('#cv-tok').value }).then(() => refresh(['models'])) }, 'Save'))));
}

async function renderMatureSettings(box) {
  const info = await api('GET', '/adult');
  const draw = async () => {
    const d = await api('GET', '/adult');
    box.innerHTML = '';
    const a = d.adult, v = d.vault;
    const set = async (patch) => { S.settings = await api('PUT', '/settings', { adult: patch }); draw(); };
    const pw = h('input', { type: 'password', placeholder: 'Private workspace password (min 8)' });
    box.append(h('h3', {}, 'Mature content'), h('div', { class: 'card', style: 'max-width:760px' },
      h('div', { class: 'hint' }, 'Optional. Off until you confirm you are an adult. Everything stays on this computer. Nothing is uploaded or synced.'),
      h('ul', { style: 'color:var(--dim);padding-left:18px' }, d.safeguards.map((s) => h('li', {}, s))),
      h('h3', {}, 'Age confirmation'),
      a.confirmed ? h('div', {}, `Confirmed ${new Date(a.confirmedAt).toLocaleString()} `, h('button', { class: 'b sm', onclick: async () => { await api('POST', '/adult/revoke'); S.settings = await api('GET', '/settings'); draw(); } }, 'Revoke'))
        : h('div', {}, h('label', { style: 'display:flex;gap:8px;align-items:center;color:var(--text)' }, h('input', { type: 'checkbox', id: 'age18' }), 'I am 18 or older and I want to use Mature ratings for adult original characters.'), h('button', { class: 'b sm', style: 'margin-top:8px', onclick: async () => { try { await api('POST', '/adult/confirm', { confirm18: $('#age18').checked }); S.settings = await api('GET', '/settings'); draw(); } catch (e) { toast(e.message, true); } } }, 'Confirm')),
      h('h3', {}, 'Visibility'),
      h('div', { class: 'row' }, h('div', {}, h('label', {}, 'Mature thumbnails'), Object.assign(h('select', { onchange: (e) => set({ visibility: e.target.value }) }, [['hidden', 'Hidden (not shown at all)'], ['blurred', 'Blurred'], ['visible', 'Visible']].map(([x, t]) => h('option', { value: x }, t))), { value: a.visibility }))),
      h('div', { class: 'hint' }, 'Applies to the Mature gallery tab and to results on the Create page.'),
      h('h3', {}, 'Private workspace'),
      v.enabled ? h('div', {}, h('div', {}, `Password set. Status: ${v.unlocked ? 'unlocked' : 'locked'}. Mature images are encrypted on disk (AES-256-GCM).`),
        v.unlocked ? h('button', { class: 'b sm', onclick: async () => { await api('POST', '/vault/lock'); draw(); } }, 'Lock now')
          : h('div', { class: 'row', style: 'margin-top:6px' }, pw, h('button', { class: 'b fix', onclick: async () => { try { await api('POST', '/vault/unlock', { password: pw.value }); draw(); } catch (e) { toast(e.message, true); } } }, 'Unlock')))
        : h('div', {}, h('div', { class: 'hint' }, 'No password yet: mature images are stored unencrypted in a separate folder. Set a password to encrypt them. There is no recovery if you forget it.'), h('div', { class: 'row', style: 'margin-top:6px' }, pw, h('button', { class: 'b fix', onclick: async () => { try { await api('POST', '/vault/setup', { password: pw.value }); draw(); toast('Encrypted workspace created'); } catch (e) { toast(e.message, true); } } }, 'Set password'))),
      h('h3', {}, 'Backend capability'),
      h('table', {}, h('tr', {}, ['Backend', 'Where it runs', 'Mature ratings', 'Limits'].map((t) => h('th', {}, t))), Object.entries(d.backends).map(([k, c]) => h('tr', {}, h('td', {}, k + (k === d.active ? ' (active)' : '')), h('td', {}, c.processing), h('td', {}, c.restricted ? (c.remoteConsent ? 'Allowed with your consent' : 'Allowed') : 'Blocked by this app'), h('td', { style: 'font-size:12px' }, c.note)))),
      h('label', { style: 'display:flex;gap:8px;align-items:center;color:var(--text);margin-top:10px' }, Object.assign(h('input', { type: 'checkbox', onchange: (e) => set({ allowRemote: e.target.checked }) }), { checked: a.allowRemote }), 'Allow mature requests to remote backends (each request must also confirm it)'),
      h('h3', {}, 'Classification filters'), h('div', { class: 'hint' }, 'Use the rating filter in History > Mature (private). The rating is the one you choose per generation. The app does not classify images automatically.'),
      h('div', { class: 'hint' }, 'Ratings: ' + d.ratings.map((r) => r.label).join(', '))));
  };
  await draw();
}

// ---------- Cloud ----------
function renderCloud(root) {
  const page = h('div', { class: 'page' });
  root.append(page);
  const base = 'https://raw.githubusercontent.com/tsukistudio-dev/tsuki-canvas/main/notebooks/';
  page.append(h('h2', {}, 'Colab and Kaggle'), h('p', { class: 'sub' }, 'Optional. Borrow a free cloud GPU for big models, and keep the app on your PC.'),
    h('div', { class: 'card', style: 'max-width:700px' }, h('ol', { style: 'line-height:1.7;margin:0;padding-left:18px' },
      h('li', {}, 'Open a notebook below in Google Colab or Kaggle and run all cells.'),
      h('li', {}, 'It starts ComfyUI with a public tunnel and prints an https URL.'),
      h('li', {}, 'In Settings pick "ComfyUI" and paste that URL.'),
      h('li', {}, 'Model names are the ones the notebook downloaded (listed in its output).')),
      h('div', { class: 'row', style: 'margin-top:14px;flex-wrap:wrap' },
        h('a', { href: 'https://colab.research.google.com/github/tsukistudio-dev/tsuki-canvas/blob/main/notebooks/colab_comfyui.ipynb', target: '_blank' }, h('button', { class: 'b' }, 'Open in Colab')),
        h('a', { href: base + 'kaggle_comfyui.ipynb', target: '_blank' }, h('button', { class: 'b' }, 'Kaggle notebook (download .ipynb)'))),
      h('div', { class: 'hint', style: 'margin-top:12px' }, 'Kaggle needs a phone-verified account to enable internet. Colab free sessions can disconnect. These services have their own terms; some limit what may run on them.')));
}

// ---------- shell ----------
const views = { create: renderCreate, edit: renderEdit, gallery: renderGallery, characters: renderCharacters, models: renderModels, cloud: renderCloud, settings: renderSettings };
export function go(view, extra) {
  const main = $('#main');
  main.firstChild?._cleanup?.();
  main.innerHTML = '';
  S.view = view;
  $$('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  const root = h('div', { class: 'view' });
  main.append(root);
  views[view](root, extra);
}
$$('#nav button').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));

(async function init() {
  try {
    [S.settings, S.hw, S.catalog, S.status] = await Promise.all([api('GET', '/settings'), api('GET', '/hardware'), api('GET', '/catalog'), api('GET', '/status')]);
    await refresh();
    S.setup = await api('GET', '/setup').catch(() => null);
    connectEvents();
    updateEngine();
    // First run: start the right model download by itself, once. The Create view shows its progress.
    if (S.setup?.needed && !S.settings.setup?.startedAt && S.settings.backend === 'sdcpp') {
      api('POST', '/setup/auto', {}).then((r) => { if (r?.item) toast(`Downloading ${r.item.title} (${fmtMB(r.item.sizeMB)}) for your PC`); }).catch(() => {});
    }
    go(new URLSearchParams(location.search).get('view') || 'create');
    if (S.settings.backend === 'sdcpp' && !S.status.engine.ok) toast('The image engine is not installed yet. Open Settings and click "Install / update engine".');
  } catch (e) { document.body.append(h('pre', { class: 'pre' }, 'Failed to start: ' + e.message)); }
})();
