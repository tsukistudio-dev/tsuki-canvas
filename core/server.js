import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureDirs, dirs, files, MODEL_KINDS } from './paths.js';
import { loadSettings, saveSettings, publicSettings, stripMasked } from './settings.js';
import { listModels, importLocal, deleteModel, CATALOG, modelsRoot, pickStarter, detectFamily } from './models.js';
import { suggestFor } from './quality.js';
import { hfSearch, hfFiles, hfDownload, parseHfRef, download } from './downloader.js';
import { listHistory, getRecord, updateRecord, deleteRecord, imagePath, newId } from './history.js';
import { jsonStore } from './store.js';
import { Engine, providers, hardware } from './engine.js';
import { installEngine } from './installer.js';
import * as sdcpp from './providers/sdcpp.js';
import { listRemoteModels } from './providers/comfyui.js';
import { checkCharacter, backendCapability, RATINGS, RATING_LABELS } from './safeguards.js';
import * as priv from './private.js';
import { finalizeImport, inspectWithRules, readMeta } from './importer.js';
import { readHeaderFromUrl, classify, describe } from './inspect.js';
import * as civitai from './civitai.js';
import { saveWorkflow, listWorkflows, deleteWorkflow, loadWorkflow, analyzeWorkflow, checkOnServer } from './workflows.js';
import { httpJson, authHeaders } from './providers/util.js';
import os from 'node:os';

const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.ico': 'image/x-icon' };

const readNotes = () => { try { return JSON.parse(fs.readFileSync(files.modelNotes, 'utf8')); } catch { return {}; } };
export function createServer({ token = '' } = {}) {
  ensureDirs(loadSettings().modelsDir);
  const stores = { characters: jsonStore(files.characters), presets: jsonStore(files.presets) };
  const engine = new Engine(stores);
  const tasks = new Map(); // downloads / installs
  const clients = new Set();
  const broadcast = (event, data) => { const m = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of clients) c.write(m); };
  engine.on('job', (j) => broadcast('job', j));
  const pushTask = (t) => broadcast('task', t);

  function startTask(title, fn) {
    const t = { id: newId(), title, status: 'running', done: 0, total: 0, error: null };
    tasks.set(t.id, t);
    pushTask(t);
    let last = 0;
    fn((p) => { t.done = p.done; t.total = p.total; if (Date.now() - last > 400) { last = Date.now(); pushTask(t); } })
      .then((r) => { t.status = 'done'; t.result = r; pushTask(t); })
      .catch((e) => { t.status = 'error'; t.error = e.message; pushTask(t); });
    return t;
  }

  const json = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(b); };
  const readBody = (req) => new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > 96e6) { reject(new Error('Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('Invalid JSON')); } });
  });

  const routes = {
    'GET /api/status': async () => ({ app: 'Tsuki Canvas', version: JSON.parse(fs.readFileSync(path.join(UI_DIR, '..', 'package.json'), 'utf8')).version, data: dirs.data, modelsDir: modelsRoot(loadSettings()), engine: await sdcpp.test(loadSettings()) }),
    'GET /api/hardware': async () => hardware(true),
    'GET /api/settings': async () => publicSettings(loadSettings()),
    'PUT /api/settings': async ({ body }) => { const clean = stripMasked(body); if (clean.adult) { delete clean.adult.confirmed; delete clean.adult.confirmedAt; } const s = saveSettings(clean); ensureDirs(s.modelsDir); return publicSettings(s); },
    'POST /api/backend/test': async ({ body }) => { const s = loadSettings(); const b = body.backend || s.backend; return providers[b]?.test ? providers[b].test(s) : { ok: true, message: 'No test available' }; },
    'GET /api/models': async () => { const st = loadSettings(); return listModels(st, readNotes(), { backend: st.backend, hw: await hardware() }); },
    'POST /api/models/inspect': async ({ body }) => {
      const st = loadSettings(); const ctx = { backend: st.backend, hw: await hardware() };
      if (body.path) { if (!fs.existsSync(body.path)) throw new Error('File not found'); return describe(inspectWithRules(body.path), ctx); }
      if (body.repo && body.file) { const ref = parseHfRef(body.repo); const url = `https://huggingface.co/${ref.repo}/resolve/${ref.rev}/${body.file.split('/').map(encodeURIComponent).join('/')}`; const p = await readHeaderFromUrl(url, st.hfToken ? { Authorization: `Bearer ${st.hfToken}` } : {}); const r = classify(p, { filename: path.basename(body.file), hints: [body.repo] }); r.sizeBytes = Number(body.sizeMB || 0) * 1048576; return describe(r, ctx); }
      throw new Error('Give a local path, or a Hugging Face repo and file');
    },
    'GET /api/civitai/search': async ({ url }) => { const st = loadSettings(); const q = url.searchParams; const nsfwOk = st.adult.confirmed && st.adult.visibility !== 'hidden' && q.get('nsfw') === '1'; return civitai.search({ query: q.get('q') || '', type: q.get('type') || '', baseModel: q.get('base') || '', includeNsfw: nsfwOk, token: st.civitaiToken }); },
    'GET /api/civitai/model': async ({ url }) => civitai.getModel(url.searchParams.get('id'), loadSettings().civitaiToken),
    'POST /api/civitai/download': async ({ body }) => {
      const st = loadSettings();
      const m = await civitai.getModel(body.modelId, st.civitaiToken);
      if (m.nsfw && !(st.adult.confirmed)) throw new Error('This listing is marked mature on Civitai. Confirm age 18+ in Settings > Mature content first.');
      const v = m.versions.find((x) => x.id === Number(body.versionId)) || m.versions[0];
      const f = v?.files.find((x) => x.id === Number(body.fileId)) || v?.files.find((x) => x.primary) || v?.files[0];
      if (!f) throw new Error('No downloadable file in that version');
      if (!/safetensor|gguf/i.test(f.format || f.name)) throw new Error('Only .safetensors and .gguf files are imported. This one is ' + (f.format || path.extname(f.name)));
      const rq = civitai.downloadRequest(f, st.civitaiToken);
      const tmp = path.join(os.tmpdir(), `tsuki-dl-${newId()}-${path.basename(f.name)}`);
      return startTask(`Download ${f.name}`, async (onP) => {
        await download(rq.url, tmp, { headers: rq.headers, onProgress: onP });
        return finalizeImport(loadSettings(), tmp, { kind: m.kind || 'auto', name: f.name, expectSha256: f.sha256, source: { from: 'civitai', modelId: m.id, versionId: v.id, modelName: m.name, versionName: v.name, baseModel: v.baseModel, trainedWords: v.trainedWords, license: m.license, url: m.url, hints: [v.baseModel, m.name, ...(m.tags || [])] } });
      });
    },
    'GET /api/workflows': async () => listWorkflows(),
    'POST /api/workflows': async ({ body }) => saveWorkflow(body.name, body.json),
    'GET /api/workflows/analyze': async ({ url }) => analyzeWorkflow(loadWorkflow(url.searchParams.get('id'))),
    'POST /api/workflows/check': async ({ body }) => { const st = loadSettings(); return checkOnServer(analyzeWorkflow(loadWorkflow(body.id)), { base: st.comfyui.url.replace(/\/$/, ''), headers: authHeaders(st.comfyui.authHeader), httpJson }); },
    'DELETE /api/workflows': async ({ url }) => { deleteWorkflow(url.searchParams.get('id')); return { ok: true }; },
    'POST /api/models/note': async ({ body }) => { const n = readNotes(); const name = path.basename(String(body.name || '')); if (!name) throw new Error('name required'); n[name] = { tags: (body.tags || []).map(String).slice(0, 12), text: String(body.text || '').slice(0, 300) }; fs.writeFileSync(files.modelNotes, JSON.stringify(n, null, 2)); return n[name]; },
    'GET /api/adult': async () => { const s = loadSettings(); return { adult: s.adult, ratings: RATINGS.map((r) => ({ id: r, label: RATING_LABELS[r] })), vault: priv.vaultStatus(), backends: Object.fromEntries(['sdcpp', 'comfyui', 'a1111', 'openai'].map((b) => [b, backendCapability(b, s)])), active: s.backend, safeguards: ['Content involving minors is blocked and cannot be enabled.', 'Intimate depictions of real people are blocked and cannot be enabled.', 'Non-SFW ratings need an adult original-character profile (age 18+, marked fictional).', 'These are text and profile checks, not image recognition.'] }; },
    'POST /api/adult/confirm': async ({ body }) => { if (body.confirm18 !== true) throw new Error('Confirm that you are 18 or older.'); return publicSettings(saveSettings({ adult: { confirmed: true, confirmedAt: Date.now() } })).adult; },
    'POST /api/adult/revoke': async () => { priv.lock(); return publicSettings(saveSettings({ adult: { confirmed: false, confirmedAt: 0 } })).adult; },
    'POST /api/vault/setup': async ({ body }) => { priv.setupVault(body.password); return priv.vaultStatus(); },
    'POST /api/vault/unlock': async ({ body }) => { priv.unlock(body.password); return priv.vaultStatus(); },
    'POST /api/vault/lock': async () => { priv.lock(); return priv.vaultStatus(); },
    'GET /api/mature': async ({ url }) => { if (!loadSettings().adult.confirmed) throw new Error('Confirm age 18+ in Settings > Mature content first.'); try { return priv.listMature({ rating: url.searchParams.get('rating') || '' }); } catch (e) { if (e.message === 'Locked') throw new Error('The private workspace is locked.'); throw e; } },
    'DELETE /api/mature': async ({ url }) => { priv.deleteMature(url.searchParams.get('id')); return { ok: true }; },
    'GET /api/models/remote': async () => listRemoteModels(loadSettings()),
    // Which settings suit this model on this machine. The Create view fills the form from this.
    'GET /api/suggest': async ({ url }) => {
      const st = loadSettings();
      const name = url.searchParams.get('model') || '';
      const hw = await hardware();
      let family = '';
      if (name) { try { family = detectFamily(resolveModel(st, 'checkpoints', name)); } catch { family = ''; } }
      return { model: name, ...suggestFor({ family, name, hw }) };
    },
    // First run: what the app should install on its own, sized to this machine.
    'GET /api/setup': async () => {
      const st = loadSettings();
      const hw = await hardware();
      const installed = (listModels(st).checkpoints || []).length;
      const starter = pickStarter(hw);
      const vramMB = (hw.gpus || []).filter((g) => g.vendor === 'nvidia' || g.vendor === 'amd').map((g) => g.vramMB || 0).sort((a, b) => b - a)[0] || 0;
      return { needed: !installed, installed, tier: hw.recommendation.tier, vramMB, startedAt: st.setup?.startedAt || 0, starter: starter ? { id: starter.id, title: starter.title, sizeMB: starter.sizeMB, license: starter.license, note: starter.note, minVramMB: starter.minVramMB || 0 } : null };
    },
    'POST /api/setup/auto': async () => {
      const st = loadSettings();
      if ((listModels(st).checkpoints || []).length) return { skipped: true, reason: 'A checkpoint is already installed.' };
      const hw = await hardware();
      const item = pickStarter(hw);
      if (!item) throw new Error('No starter model is available for this machine');
      const t = startTask(`Download ${item.title}`, (onP) => hfDownload(loadSettings(), item, onP));
      saveSettings({ setup: { startedAt: Date.now(), starterId: item.id } });
      return { taskId: t.id, item: { id: item.id, title: item.title, sizeMB: item.sizeMB, note: item.note } };
    },
    'GET /api/catalog': async () => CATALOG,
    'POST /api/models/catalog': async ({ body }) => {
      const item = CATALOG.find((c) => c.id === body.id);
      if (!item) throw new Error('Unknown catalog item');
      return startTask(`Download ${item.title}`, (onP) => hfDownload(loadSettings(), item, onP));
    },
    'GET /api/hf/search': async ({ url }) => hfSearch(url.searchParams.get('q') || '', loadSettings().hfToken, { filter: url.searchParams.get('filter') || '' }),
    'GET /api/hf/files': async ({ url }) => hfFiles(parseHfRef(url.searchParams.get('repo') || '').repo, loadSettings().hfToken),
    'POST /api/models/hf': async ({ body }) => {
      const ref = parseHfRef(body.repo);
      const file = body.file || ref.file;
      if (!file) throw new Error('Choose a file in the repository');
      const tmpKind = MODEL_KINDS[body.kind] ? body.kind : 'checkpoints';
      return startTask(`Download ${path.basename(file)}`, async (onP) => {
        const tmpDir = path.join(os.tmpdir(), `tsuki-hf-${newId()}`); fs.mkdirSync(tmpDir, { recursive: true });
        const st = loadSettings(); const root = { ...st, modelsDir: tmpDir };
        const got = await hfDownload(root, { repo: ref.repo, rev: ref.rev, file, kind: tmpKind }, onP);
        return finalizeImport(st, got, { kind: body.kind || 'auto', name: path.basename(file), source: { from: 'huggingface', repo: ref.repo, file, hints: [ref.repo, file] } });
      });
    },
    'POST /api/models/url': async ({ body }) => {
      const u = new URL(body.url);
      if (!/^https?:$/.test(u.protocol)) throw new Error('Only http(s) URLs');
      if (!MODEL_KINDS[body.kind]) throw new Error('Unknown kind');
      const name = path.basename(u.pathname) || 'model.safetensors';
      return startTask(`Download ${name}`, (onP) => download(u.href, path.join(modelsRoot(loadSettings()), MODEL_KINDS[body.kind], name), { onProgress: onP }));
    },
    'POST /api/models/import': async ({ body }) => {
      if (!body.path || !fs.existsSync(body.path)) throw new Error('File not found');
      const r = await finalizeImport(loadSettings(), body.path, { kind: body.kind || 'auto', source: { from: 'local' }, mode: body.mode === 'link' ? 'link' : 'copy' });
      return { path: r.path, kind: r.kind, name: r.name, warning: r.warning, family: r.info.family, detected: r.info.kind };
    },
    'DELETE /api/models': async ({ url }) => ({ ok: deleteModel(loadSettings(), url.searchParams.get('kind'), url.searchParams.get('name')) }),
    'POST /api/engine/install': async ({ body }) => {
      const hw = await hardware();
      return startTask('Install image engine', async (onP) => { const r = await installEngine(body.variant || hw.recommendation.sdcppVariant, onP); saveSettings({ sdcpp: { bin: r.bin } }); return r; });
    },
    'POST /api/generate': async ({ body }) => engine.submit(body),
    'GET /api/jobs': async () => engine.list(),
    'POST /api/jobs/cancel': async ({ body }) => ({ ok: engine.cancel(body.id) }),
    'GET /api/tasks': async () => [...tasks.values()],
    'GET /api/history': async ({ url }) => listHistory({ limit: +(url.searchParams.get('limit') || 200), favorite: url.searchParams.get('favorite') === '1', q: url.searchParams.get('q') || '' }),
    'PATCH /api/history': async ({ url, body }) => updateRecord(url.searchParams.get('id'), { favorite: !!body.favorite }),
    'DELETE /api/history': async ({ url }) => { deleteRecord(url.searchParams.get('id')); return { ok: true }; },
    'GET /api/characters': async () => stores.characters.list(),
    'POST /api/characters': async ({ body }) => { if (!body.name) throw new Error('Name required'); checkCharacter(body); return stores.characters.upsert(body); },
    'DELETE /api/characters': async ({ url }) => { stores.characters.remove(url.searchParams.get('id')); return { ok: true }; },
    'GET /api/presets': async () => stores.presets.list(),
    'POST /api/presets': async ({ body }) => { if (!body.name) throw new Error('Name required'); return stores.presets.upsert(body); },
    'DELETE /api/presets': async ({ url }) => { stores.presets.remove(url.searchParams.get('id')); return { ok: true }; },
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      // Block DNS-rebinding and cross-site requests against the local API.
      const host = (req.headers.host || '').replace(/:\d+$/, '');
      const remoteMode = !!token;
      if (!remoteMode && !['localhost', '127.0.0.1', '[::1]'].includes(host)) { res.writeHead(403); return res.end('Forbidden host'); }
      if (!remoteMode && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) { res.writeHead(403); return res.end('Forbidden origin'); }
      if (remoteMode && url.pathname.startsWith('/api/') && req.headers.authorization !== `Bearer ${token}` && url.searchParams.get('token') !== token) return json(res, 401, { error: 'Unauthorized' });

      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write('retry: 2000\n\n');
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (url.pathname.startsWith('/api/mature-image/')) {
        if (!loadSettings().adult.confirmed) { res.writeHead(403); return res.end(); }
        try { const f = decodeURIComponent(url.pathname.slice('/api/mature-image/'.length)); const buf = priv.readMatureImage(f); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'image/png', 'Cache-Control': 'no-store' }); return res.end(buf); }
        catch { res.writeHead(404); return res.end(); }
      }
      if (url.pathname.startsWith('/api/image/')) {
        const p = imagePath(decodeURIComponent(url.pathname.slice('/api/image/'.length)));
        if (!fs.existsSync(p)) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'image/png', 'Cache-Control': 'max-age=31536000, immutable' });
        return fs.createReadStream(p).pipe(res);
      }
      const handler = routes[`${req.method} ${url.pathname}`];
      if (url.pathname.startsWith('/api/')) {
        if (!handler) return json(res, 404, { error: 'No such endpoint' });
        const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
        try { return json(res, 200, await handler({ url, body, req })); }
        catch (e) { return json(res, 400, { error: e.message }); }
      }
      // static UI
      let rel = url.pathname === '/' ? '/index.html' : url.pathname;
      const file = path.normalize(path.join(UI_DIR, rel));
      if (!file.startsWith(UI_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    } catch (e) { json(res, 500, { error: e.message }); }
  });
  return { server, engine, stores };
}

export function listen({ port = 0, host = '127.0.0.1', token = '' } = {}) {
  const s = createServer({ token });
  return new Promise((resolve) => s.server.listen(port, host, () => resolve({ ...s, port: s.server.address().port })));
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('core/server.js')) {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
  const { port } = await listen({ port: +arg('port', 7861), host: arg('host', '127.0.0.1'), token: arg('token', process.env.TSUKI_TOKEN || '') });
  console.log(`Tsuki Canvas server on http://${arg('host', '127.0.0.1')}:${port}`);
}
