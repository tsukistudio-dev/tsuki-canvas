import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { modelsRoot } from './models.js';
import { MODEL_KINDS } from './paths.js';

const HF = 'https://huggingface.co';
const UA = { 'User-Agent': 'TsukiCanvas/0.1 (+https://github.com/tsukistudio-dev/tsuki-canvas)' };

function auth(token) { return token ? { Authorization: `Bearer ${token}` } : {}; }

export async function hfSearch(query, token, { filter = '', limit = 20 } = {}) {
  const u = new URL(`${HF}/api/models`);
  u.searchParams.set('search', query);
  u.searchParams.set('limit', String(limit));
  u.searchParams.set('sort', 'downloads');
  if (filter) u.searchParams.set('filter', filter);
  const r = await fetch(u, { headers: { ...UA, ...auth(token) } });
  if (!r.ok) throw new Error(`Hugging Face search failed: HTTP ${r.status}`);
  return (await r.json()).map((m) => ({ id: m.id, downloads: m.downloads, likes: m.likes, tags: (m.tags || []).slice(0, 8), gated: !!m.gated }));
}

export async function hfFiles(repo, token) {
  const r = await fetch(`${HF}/api/models/${repo}/tree/main?recursive=true`, { headers: { ...UA, ...auth(token) } });
  if (r.status === 401 || r.status === 403) throw new Error('This repository is gated or private. Add a Hugging Face token in Settings and accept the license on the model page.');
  if (!r.ok) throw new Error(`Hugging Face tree failed: HTTP ${r.status}`);
  return (await r.json()).filter((f) => f.type === 'file' && /\.(safetensors|gguf|ckpt|pt|pth|bin)$/i.test(f.path))
    .map((f) => ({ path: f.path, sizeMB: Math.round((f.lfs?.size || f.size) / 1048576) }));
}

// Accept "user/repo", a repo URL, or a /blob/ or /resolve/ file URL.
export function parseHfRef(input) {
  const s = input.trim();
  const m = s.match(/huggingface\.co\/([^/]+\/[^/]+)(?:\/(?:blob|resolve)\/([^/]+)\/(.+?))?(?:\?.*)?$/);
  if (m) return { repo: m[1], rev: m[2] || 'main', file: m[3] ? decodeURIComponent(m[3]) : '' };
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) return { repo: s, rev: 'main', file: '' };
  throw new Error('Not a Hugging Face reference');
}

// Resumable download with progress callback. Writes to .part, renames on success.
export async function download(url, dest, { headers = {}, onProgress, signal } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + '.part';
  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  const res = await fetch(url, { headers: { ...UA, ...headers, ...(have ? { Range: `bytes=${have}-` } : {}) }, redirect: 'follow', signal });
  if (res.status === 416) { fs.renameSync(part, dest); return dest; }
  if (!res.ok && res.status !== 206) {
    if (res.status === 401 || res.status === 403) throw new Error('Access denied. Gated model: accept its license on huggingface.co and set a token in Settings.');
    throw new Error(`Download failed: HTTP ${res.status}`);
  }
  if (res.status === 200 && have) have = 0; // server ignored Range
  const total = have + Number(res.headers.get('content-length') || 0);
  let done = have;
  const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
  const body = Readable.fromWeb(res.body);
  body.on('data', (c) => { done += c.length; onProgress?.({ done, total }); });
  await pipeline(body, out);
  fs.renameSync(part, dest);
  return dest;
}

export function hfDownload(settings, { repo, file, kind, saveAs, rev = 'main' }, onProgress, signal) {
  if (!MODEL_KINDS[kind]) throw new Error('Unknown model kind');
  const name = path.basename(saveAs || file);
  const dest = path.join(modelsRoot(settings), MODEL_KINDS[kind], name);
  const url = `${HF}/${repo}/resolve/${rev}/${file.split('/').map(encodeURIComponent).join('/')}`;
  return download(url, dest, { headers: auth(settings.hfToken), onProgress, signal });
}
