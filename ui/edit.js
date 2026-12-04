// Inpaint / outpaint editor: paint a mask over an image, or extend the canvas, then regenerate only that area.
import { h, api, toast, pickImage, loadImage, imgUrl, urlToDataUrl } from './lib.js';
import { S, modelSelect, openLightbox, progressBlock } from './app.js';

const MAXSIDE = 1024;

export function renderEdit(root, extra) {
  const side = h('div', { class: 'side' });
  const stage = h('div', { class: 'stage' });
  root.append(side, stage);
  const st = { prompt: extra?.prompt || '', negative: '', model: '', steps: 20, cfg: 7, strength: 1, brush: 40, erase: false, seed: -1, batch: 1, sampler: 'euler_a', mode: 'inpaint' };
  let base = document.createElement('canvas'); // image pixels
  let mask = document.createElement('canvas'); // painted mask (alpha)
  base.width = base.height = mask.width = mask.height = 0;
  let view, vctx, drawing = false, jobId = null;

  async function setImage(src) {
    const img = await loadImage(src);
    let w = img.naturalWidth, hgt = img.naturalHeight;
    const k = Math.min(1, MAXSIDE / Math.max(w, hgt));
    w = Math.round((w * k) / 8) * 8; hgt = Math.round((hgt * k) / 8) * 8;
    base.width = mask.width = w; base.height = mask.height = hgt;
    base.getContext('2d').drawImage(img, 0, 0, w, hgt);
    mask.getContext('2d').clearRect(0, 0, w, hgt);
    drawView(); side.querySelector('#e-dim') && (side.querySelector('#e-dim').textContent = `${w} x ${hgt}`);
  }
  if (extra?.fromUrl) urlToDataUrl(extra.fromUrl).then(setImage);

  function drawView() {
    if (!view) return;
    view.width = base.width; view.height = base.height;
    vctx = view.getContext('2d');
    vctx.clearRect(0, 0, view.width, view.height);
    vctx.drawImage(base, 0, 0);
    // red overlay for masked pixels
    const tmp = document.createElement('canvas'); tmp.width = mask.width; tmp.height = mask.height;
    const t = tmp.getContext('2d');
    t.drawImage(mask, 0, 0); t.globalCompositeOperation = 'source-in'; t.fillStyle = 'rgba(255,60,110,0.55)'; t.fillRect(0, 0, tmp.width, tmp.height);
    vctx.drawImage(tmp, 0, 0);
  }

  function extend(dir, px) {
    if (!base.width) return toast('Load an image first', true);
    const nb = document.createElement('canvas'), nm = document.createElement('canvas');
    const dx = dir === 'left' ? px : 0, dy = dir === 'up' ? px : 0;
    const w = base.width + (dir === 'left' || dir === 'right' ? px : 0), hgt = base.height + (dir === 'up' || dir === 'down' ? px : 0);
    nb.width = nm.width = w; nb.height = nm.height = hgt;
    const bc = nb.getContext('2d'); bc.fillStyle = '#808080'; bc.fillRect(0, 0, w, hgt);
    // smear the nearest edge into the new area so the model sees plausible context
    bc.drawImage(base, dx, dy);
    const sx = dir === 'left' ? 0 : dir === 'right' ? base.width - 1 : 0, sy = dir === 'up' ? 0 : dir === 'down' ? base.height - 1 : 0;
    if (dir === 'left') bc.drawImage(base, sx, 0, 1, base.height, 0, 0, px, base.height);
    if (dir === 'right') bc.drawImage(base, sx, 0, 1, base.height, base.width, 0, px, base.height);
    if (dir === 'up') bc.drawImage(base, 0, sy, base.width, 1, 0, 0, base.width, px);
    if (dir === 'down') bc.drawImage(base, 0, sy, base.width, 1, 0, base.height, base.width, px);
    const mc = nm.getContext('2d'); mc.drawImage(mask, dx, dy);
    mc.fillStyle = '#fff';
    if (dir === 'left') mc.fillRect(0, 0, px, hgt); if (dir === 'right') mc.fillRect(base.width, 0, px, hgt);
    if (dir === 'up') mc.fillRect(0, 0, w, px); if (dir === 'down') mc.fillRect(0, base.height, w, px);
    base = nb; mask = nm; drawView();
    side.querySelector('#e-dim').textContent = `${w} x ${hgt}`;
  }

  function exportPair() {
    const w = Math.round(base.width / 8) * 8, hgt = Math.round(base.height / 8) * 8;
    const m = document.createElement('canvas'); m.width = w; m.height = hgt;
    const c = m.getContext('2d'); c.fillStyle = '#000'; c.fillRect(0, 0, w, hgt);
    // binarise: any painted alpha becomes white
    const src = mask.getContext('2d').getImageData(0, 0, mask.width, mask.height);
    const out = c.getImageData(0, 0, w, hgt);
    for (let i = 0; i < src.data.length; i += 4) if (src.data[i + 3] > 24) { out.data[i] = out.data[i + 1] = out.data[i + 2] = 255; }
    c.putImageData(out, 0, 0);
    return { init: base.toDataURL('image/png'), mask: m.toDataURL('image/png'), width: w, height: hgt };
  }

  function pos(e) { const r = view.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * view.width, ((e.clientY - r.top) / r.height) * view.height]; }
  function paint(e) {
    const [x, y] = pos(e); const c = mask.getContext('2d');
    c.globalCompositeOperation = st.erase ? 'destination-out' : 'source-over';
    c.fillStyle = '#fff'; c.beginPath(); c.arc(x, y, st.brush / 2, 0, Math.PI * 2); c.fill(); drawView();
  }

  async function run() {
    if (!base.width) return toast('Load an image first', true);
    try {
      const p = exportPair();
      const m = mask.getContext('2d').getImageData(0, 0, mask.width, mask.height).data;
      let any = false; for (let i = 3; i < m.length; i += 4) if (m[i] > 24) { any = true; break; }
      if (!any) return toast('Paint over the area to change, or extend the canvas first', true);
      const j = await api('POST', '/generate', { mode: 'inpaint', ...p, prompt: st.prompt, negative: st.negative, model: st.model, steps: st.steps, cfg: st.cfg, strength: st.strength, seed: st.seed, batch: st.batch, sampler: st.sampler });
      jobId = j.id; S.jobs.set(j.id, j); drawStage();
    } catch (e) { toast(e.message, true); }
  }

  const f = (l, el) => h('div', {}, h('label', {}, l), el);
  const rng = (k, min, max, step, lbl) => f(`${lbl} ${st[k]}`, h('input', { type: 'range', min, max, step, value: st[k], oninput: (e) => { st[k] = Number(e.target.value); e.target.previousSibling.textContent = `${lbl} ${e.target.value}`; } }));
  side.append(h('h2', {}, 'Edit'), h('p', { class: 'sub' }, 'Inpaint: paint what to change. Outpaint: extend the canvas.'),
    h('div', { class: 'row' }, h('button', { class: 'b', onclick: () => pickImage(setImage) }, 'Open image'), h('div', { class: 'fix hint', id: 'e-dim' }, '')),
    f('Prompt (describe the final look of the changed area)', h('textarea', { oninput: (e) => (st.prompt = e.target.value) }, st.prompt)),
    f('Negative prompt', h('textarea', { style: 'min-height:50px', oninput: (e) => (st.negative = e.target.value) })),
    f('Model (an inpainting checkpoint works best)', modelSelect('checkpoints', '', { empty: 'Select a model', onchange: (e) => (st.model = e.target.value) })),
    h('h3', {}, 'Mask brush'), rng('brush', 5, 200, 1, 'Size'),
    h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'b', id: 'b-paint', onclick: (e) => { st.erase = false; e.target.classList.add('primary'); side.querySelector('#b-erase').classList.remove('primary'); } }, 'Paint'), h('button', { class: 'b', id: 'b-erase', onclick: (e) => { st.erase = true; e.target.classList.add('primary'); side.querySelector('#b-paint').classList.remove('primary'); } }, 'Erase'),
      h('button', { class: 'b', onclick: () => { mask.getContext('2d').clearRect(0, 0, mask.width, mask.height); drawView(); } }, 'Clear'),
      h('button', { class: 'b', onclick: () => { const c = mask.getContext('2d'); const d = c.getImageData(0, 0, mask.width, mask.height); for (let i = 3; i < d.data.length; i += 4) { const on = d.data[i] > 24; d.data[i - 3] = d.data[i - 2] = d.data[i - 1] = 255; d.data[i] = on ? 0 : 255; } c.putImageData(d, 0, 0); drawView(); } }, 'Invert')),
    h('h3', {}, 'Outpaint (extend canvas)'),
    h('div', { class: 'row' }, ['left', 'right', 'up', 'down'].map((d) => h('button', { class: 'b sm', onclick: () => extend(d, 128) }, { left: '← 128', right: '128 →', up: '↑ 128', down: '↓ 128' }[d]))),
    h('div', { class: 'hint' }, 'New area is masked automatically. Extend, then press Generate.'),
    h('h3', {}, 'Sampling'),
    h('div', { class: 'row' }, f('Steps', h('input', { type: 'number', value: st.steps, oninput: (e) => (st.steps = +e.target.value) })), f('CFG', h('input', { type: 'number', step: 0.5, value: st.cfg, oninput: (e) => (st.cfg = +e.target.value) })), f('Seed', h('input', { type: 'number', value: st.seed, oninput: (e) => (st.seed = +e.target.value) }))),
    rng('strength', 0.2, 1, 0.05, 'Change strength'),
    h('div', { style: 'height:14px' }), h('button', { class: 'b primary', style: 'width:100%;padding:12px', onclick: run }, 'Generate'));
  side.querySelector('#b-paint').classList.add('primary');

  const wrap = h('div', { class: 'canvaswrap' }, view = h('canvas', {}));
  view.addEventListener('pointerdown', (e) => { if (!base.width) return; drawing = true; view.setPointerCapture(e.pointerId); paint(e); });
  view.addEventListener('pointermove', (e) => drawing && paint(e));
  view.addEventListener('pointerup', () => (drawing = false));
  view.width = 640; view.height = 400; view.getContext('2d').fillStyle = '#1c1c25'; view.getContext('2d').fillRect(0, 0, 640, 400);
  const results = h('div', {});
  stage.append(wrap, results);

  function drawStage() {
    results.innerHTML = '';
    const j = jobId && S.jobs.get(jobId);
    if (!j) return;
    if (j.status === 'running' || j.status === 'queued') results.append(progressBlock(j));
    else if (j.status === 'error') results.append(h('div', { class: 'card', style: 'color:var(--err)' }, j.error));
    if (j.results?.length) results.append(h('div', { class: 'results' }, j.results.map((r) => h('div', {}, h('div', { class: 'thumb', style: 'aspect-ratio:auto', onclick: () => openLightbox(r) }, h('img', { src: imgUrl(r), style: 'height:auto' })), h('button', { class: 'b sm', style: 'margin-top:6px', onclick: async () => { await setImage(await urlToDataUrl(imgUrl(r))); toast('Result loaded as the new base'); } }, 'Use as base')))));
  }
  const sub = (k) => { if (S.view === 'edit' && (k === 'job' || k === 'done')) drawStage(); };
  S.listeners.add(sub); root._cleanup = () => S.listeners.delete(sub);
}
