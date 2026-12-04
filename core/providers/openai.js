// Optional external API: any OpenAI-compatible images endpoint (OpenAI, LocalAI, many gateways).
// Never required. The key stays on disk in the user's own settings file.
import { dataUrlToBuffer, httpJson } from './util.js';

export async function generate(req, ctx) {
  const { settings, signal, progress } = ctx;
  const c = settings.openai;
  if (!c.apiKey) throw new Error('No API key set. This backend is optional; use a local backend for no-account operation.');
  const headers = { Authorization: `Bearer ${c.apiKey}` };
  const size = `${req.width}x${req.height}`;
  const out = [];
  for (let i = 0; i < req.batch; i++) {
    let r;
    if (req.init) {
      const fd = new FormData();
      const im = dataUrlToBuffer(req.init);
      fd.append('image', new Blob([im.buf], { type: im.mime }), 'image.png');
      if (req.mask) { const m = dataUrlToBuffer(req.mask); fd.append('mask', new Blob([m.buf], { type: m.mime }), 'mask.png'); }
      fd.append('prompt', req.prompt); fd.append('model', c.model); fd.append('size', size);
      r = await httpJson(`${c.baseUrl}/images/edits`, { method: 'POST', headers, body: fd, signal });
    } else {
      r = await httpJson(`${c.baseUrl}/images/generations`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, signal, body: JSON.stringify({ model: c.model, prompt: req.prompt, size, n: 1 }) });
    }
    const d = r.data?.[0];
    if (!d) throw new Error('The API returned no image');
    const buffer = d.b64_json ? Buffer.from(d.b64_json, 'base64') : Buffer.from(await (await fetch(d.url, { signal })).arrayBuffer());
    out.push({ buffer, seed: req.seed, ext: 'png' });
    progress((i + 1) / req.batch, `Image ${i + 1}/${req.batch} done`);
  }
  return out;
}
export async function test(settings) {
  const c = settings.openai;
  if (!c.apiKey) return { ok: false, message: 'No API key set' };
  try { await httpJson(`${c.baseUrl}/models`, { headers: { Authorization: `Bearer ${c.apiKey}` }, signal: AbortSignal.timeout(8000) }); return { ok: true, message: 'API reachable' }; }
  catch (e) { return { ok: false, message: e.message }; }
}
