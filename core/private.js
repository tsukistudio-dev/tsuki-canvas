// Mature collection + optional encrypted private workspace.
// - Non-SFW images never go to the public history. They go to DATA/mature.
// - If a password vault is set up, everything in mature/ is encrypted at rest (AES-256-GCM, key from scrypt).
// - The key lives only in memory while unlocked. Nothing here ever uploads anything.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dirs, DATA } from './paths.js';
import { newId } from './history.js';

export const matureDir = path.join(DATA, 'mature');
const vaultFile = path.join(DATA, 'vault.json');
const MAGIC = Buffer.from('TSKV1');
let key = null;

const kdf = (pw, salt) => crypto.scryptSync(pw, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
function seal(buf, k) { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', k, iv); const ct = Buffer.concat([c.update(buf), c.final()]); return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]); }
function open(buf, k) {
  if (!buf.subarray(0, 5).equals(MAGIC)) throw new Error('Not an encrypted file');
  const d = crypto.createDecipheriv('aes-256-gcm', k, buf.subarray(5, 17)); d.setAuthTag(buf.subarray(17, 33));
  return Buffer.concat([d.update(buf.subarray(33)), d.final()]);
}

export const vaultExists = () => fs.existsSync(vaultFile);
export const isUnlocked = () => !!key;
export function vaultStatus() { return { enabled: vaultExists(), unlocked: isUnlocked() }; }

export function setupVault(password) {
  if (vaultExists()) throw new Error('A private workspace password is already set.');
  if (typeof password !== 'string' || password.length < 8) throw new Error('Use a password of at least 8 characters. It cannot be recovered if you forget it.');
  const salt = crypto.randomBytes(16);
  const k = kdf(password, salt);
  fs.writeFileSync(vaultFile, JSON.stringify({ v: 1, salt: salt.toString('hex'), check: seal(Buffer.from('tsuki-vault-ok'), k).toString('base64') }));
  // Encrypt anything already in the mature collection.
  key = k;
  fs.mkdirSync(matureDir, { recursive: true });
  for (const n of fs.readdirSync(matureDir)) {
    const p = path.join(matureDir, n);
    if (n.endsWith('.enc')) continue;
    fs.writeFileSync(p + '.enc', seal(fs.readFileSync(p), k)); fs.rmSync(p);
  }
}
export function unlock(password) {
  if (!vaultExists()) throw new Error('No private workspace password is set.');
  const v = JSON.parse(fs.readFileSync(vaultFile, 'utf8'));
  const k = kdf(String(password || ''), Buffer.from(v.salt, 'hex'));
  try { if (open(Buffer.from(v.check, 'base64'), k).toString() !== 'tsuki-vault-ok') throw new Error(); } catch { throw new Error('Wrong password.'); }
  key = k;
}
export function lock() { key = null; }

function write(name, buf) {
  fs.mkdirSync(matureDir, { recursive: true });
  if (vaultExists()) { if (!key) throw new Error('The private workspace is locked. Unlock it in Settings > Mature content first.'); fs.writeFileSync(path.join(matureDir, name + '.enc'), seal(buf, key)); }
  else fs.writeFileSync(path.join(matureDir, name), buf);
}
function read(name) {
  const plain = path.join(matureDir, name), enc = plain + '.enc';
  if (fs.existsSync(enc)) { if (!key) throw new Error('Locked'); return open(fs.readFileSync(enc), key); }
  return fs.readFileSync(plain);
}
export const requireWritable = () => { if (vaultExists() && !key) throw new Error('The private workspace is locked. Unlock it in Settings > Mature content first.'); };

export function saveMature(buf, meta, ext = 'png') {
  const id = meta.id || newId();
  const rec = { ...meta, id, file: `${id}.${ext}`, created: Date.now(), collection: 'mature', encrypted: vaultExists() };
  write(`${id}.${ext}`, buf);
  write(`${id}.json`, Buffer.from(JSON.stringify(rec)));
  return rec;
}
export function listMature({ rating } = {}) {
  if (!fs.existsSync(matureDir)) return [];
  if (vaultExists() && !key) throw new Error('Locked');
  const out = [];
  for (const n of fs.readdirSync(matureDir)) {
    if (!/\.json(\.enc)?$/.test(n)) continue;
    try { out.push(JSON.parse(read(n.replace(/\.enc$/, '')).toString())); } catch { /* skip */ }
  }
  return out.filter((r) => !rating || r.rating === rating).sort((a, b) => b.created - a.created);
}
export function readMatureImage(file) {
  if (!/^[a-z0-9]+\.(png|jpg|jpeg|webp)$/.test(file)) throw new Error('bad file');
  return read(file);
}
export function deleteMature(id) {
  if (!/^[a-z0-9]+$/.test(id)) throw new Error('bad id');
  for (const n of fs.readdirSync(matureDir)) if (n.startsWith(id + '.')) fs.rmSync(path.join(matureDir, n));
}
