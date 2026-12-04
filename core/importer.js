// Universal importer: take any model file (local, Hugging Face, Civitai, URL), inspect it, put it in the right folder,
// verify its hash when the source gave one, and remember where it came from.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, dirs, MODEL_KINDS } from './paths.js';
import { inspectFile, loadUserRules } from './inspect.js';

const META = path.join(DATA, 'model-meta.json');
export const detectorsDir = path.join(DATA, 'detectors');
export const readMeta = () => { try { return JSON.parse(fs.readFileSync(META, 'utf8')); } catch { return {}; } };
export function writeMeta(name, patch) { const m = readMeta(); m[name] = { ...(m[name] || {}), ...patch }; fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(META, JSON.stringify(m, null, 2)); }
export const inspectWithRules = (file, hints = []) => inspectFile(file, { extraRules: loadUserRules(detectorsDir), hints });

export function sha256File(file) {
  return new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });
}

const FOLDER = (k) => MODEL_KINDS[k];
// Decide the folder: the file's own structure wins over what the source claims. Returns { kind, warning? }.
export function chooseKind(info, claimed) {
  if (info.kind && info.kind !== 'unknown') {
    const k = info.kind === 'ipadapter' ? 'ipadapter' : info.kind;
    if (claimed && claimed !== 'auto' && claimed !== k && MODEL_KINDS[claimed]) return { kind: k, warning: `The source says "${claimed}" but the file contents look like "${k}". Stored as ${k}.` };
    return { kind: k };
  }
  if (claimed && claimed !== 'auto' && MODEL_KINDS[claimed]) return { kind: claimed, warning: 'The file was not recognised, so the type you chose was used without verification.' };
  throw new Error(`Could not tell what this file is (${info.details?.error || info.details?.note || 'unrecognised structure'}). Choose the type yourself, or add a detector rule (docs/MODELS.md).`);
}

// Move a finished download (or local file) into the library. mode: 'move' | 'copy' | 'link'.
export async function finalizeImport(settings, srcPath, { kind = 'auto', name, expectSha256, source = {}, mode = 'move' } = {}) {
  const root = settings.modelsDir || dirs.models;
  const info = inspectWithRules(srcPath, source.hints || []);
  if (info.format === 'pickle') throw new Error('This is a pickle-based file (.ckpt/.pt/.bin). Pickles can run code when loaded, so this app does not import them. Convert it to .safetensors first.');
  let sha = null;
  if (expectSha256) {
    sha = await sha256File(srcPath);
    if (sha.toLowerCase() !== expectSha256.toLowerCase()) { try { fs.rmSync(srcPath); } catch { /* ignore */ } throw new Error('Hash mismatch: the downloaded file does not match the published SHA-256. It was deleted.'); }
  }
  const ch = chooseKind(info, kind);
  const fname = path.basename(name || srcPath).replace(/[^\w.\- ()]/g, '_');
  const dest = path.join(root, FOLDER(ch.kind), fname);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) throw new Error(`A file named ${fname} already exists in ${FOLDER(ch.kind)}.`);
  if (mode === 'move') { try { fs.renameSync(srcPath, dest); } catch { fs.copyFileSync(srcPath, dest); fs.rmSync(srcPath); } }
  else if (mode === 'link') { try { fs.linkSync(srcPath, dest); } catch { fs.symlinkSync(srcPath, dest); } }
  else fs.copyFileSync(srcPath, dest);
  writeMeta(fname, { ...source, hints: undefined, sha256: sha || source.sha256 || undefined, importedAt: Date.now(), detectedKind: ch.kind });
  return { path: dest, kind: ch.kind, name: fname, warning: ch.warning, info };
}
