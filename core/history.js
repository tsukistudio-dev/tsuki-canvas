import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dirs } from './paths.js';

export function newId() { return Date.now().toString(36) + crypto.randomBytes(3).toString('hex'); }

export function saveImage(buf, meta, ext = 'png') {
  fs.mkdirSync(dirs.history, { recursive: true });
  const id = meta.id || newId();
  fs.writeFileSync(path.join(dirs.history, `${id}.${ext}`), buf);
  const record = { ...meta, id, file: `${id}.${ext}`, created: Date.now() };
  fs.writeFileSync(path.join(dirs.history, `${id}.json`), JSON.stringify(record, null, 2));
  return record;
}

export function listHistory({ limit = 200, favorite, q } = {}) {
  let names = [];
  try { names = fs.readdirSync(dirs.history).filter((n) => n.endsWith('.json')); } catch { return []; }
  const recs = [];
  for (const n of names) {
    try { recs.push(JSON.parse(fs.readFileSync(path.join(dirs.history, n), 'utf8'))); } catch { /* skip corrupt */ }
  }
  return recs
    .filter((r) => (favorite ? r.favorite : true))
    .filter((r) => (q ? JSON.stringify([r.prompt, r.model, r.mode]).toLowerCase().includes(q.toLowerCase()) : true))
    .sort((a, b) => b.created - a.created).slice(0, limit);
}

export function getRecord(id) {
  if (!/^[a-z0-9]+$/.test(id)) throw new Error('bad id');
  return JSON.parse(fs.readFileSync(path.join(dirs.history, `${id}.json`), 'utf8'));
}
export function updateRecord(id, patch) {
  const r = { ...getRecord(id), ...patch };
  fs.writeFileSync(path.join(dirs.history, `${id}.json`), JSON.stringify(r, null, 2));
  return r;
}
export function deleteRecord(id) {
  const r = getRecord(id);
  fs.rmSync(path.join(dirs.history, r.file), { force: true });
  fs.rmSync(path.join(dirs.history, `${id}.json`), { force: true });
}
export function imagePath(file) {
  if (!/^[a-z0-9]+\.(png|jpg|jpeg|webp)$/.test(file)) throw new Error('bad file');
  return path.join(dirs.history, file);
}
