import fs from 'node:fs';
import path from 'node:path';
import { dirs } from '../paths.js';
import { newId } from '../history.js';

export function dataUrlToBuffer(u) {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(u || '');
  if (!m) throw new Error('Expected a base64 data URL image');
  return { mime: m[1], buf: Buffer.from(m[2], 'base64') };
}
export function writeTemp(dataUrl, ext = 'png') {
  fs.mkdirSync(dirs.tmp, { recursive: true });
  const f = path.join(dirs.tmp, `${newId()}.${ext}`);
  fs.writeFileSync(f, dataUrlToBuffer(dataUrl).buf);
  return f;
}
export function randomSeed() { return Math.floor(Math.random() * 2 ** 32); }
export function sleep(ms, signal) {
  return new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('Cancelled')); }, { once: true });
  });
}
export function authHeaders(h) {
  if (!h) return {};
  const i = h.indexOf(':');
  return i > 0 ? { [h.slice(0, i).trim()]: h.slice(i + 1).trim() } : { Authorization: h };
}
export async function httpJson(url, opts = {}) {
  const r = await fetch(url, opts);
  const text = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}: ${text.slice(0, 300)}`);
  try { return JSON.parse(text); } catch { return text; }
}
