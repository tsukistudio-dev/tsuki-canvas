// Civitai catalog, using its documented public REST API (https://developer.civitai.com/docs/api/public-rest).
// Search and metadata need no account. Many downloads need a free API key (Settings). We never scrape the website.
const BASE = 'https://civitai.com/api/v1';
const UA = { 'User-Agent': 'TsukiCanvas/0.2 (+https://github.com/tsukistudio-dev/tsuki-canvas)' };
const auth = (token) => (token ? { Authorization: `Bearer ${token}` } : {});

// Civitai "type" -> our model folder. Types we cannot use return null (shown, but not downloadable).
export const TYPE_TO_KIND = { Checkpoint: 'checkpoints', LORA: 'loras', LoCon: 'loras', DoRA: 'loras', TextualInversion: 'embeddings', VAE: 'vae', Controlnet: 'controlnet', Upscaler: 'upscalers' };
export const SEARCH_TYPES = ['Checkpoint', 'LORA', 'LoCon', 'TextualInversion', 'VAE', 'Controlnet', 'Upscaler'];

async function getJson(url, token) {
  const r = await fetch(url, { headers: { ...UA, ...auth(token) }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'Civitai refused the request. Add a free API key in Settings.' : r.status === 429 ? 'Civitai rate limit reached. Try again in a minute.' : `Civitai HTTP ${r.status}`);
  return r.json();
}

// Reduce a model+version payload to what the app uses. Images are intentionally dropped: the app never shows Civitai previews.
export function summarizeModel(m) {
  return {
    id: m.id, name: m.name, type: m.type, kind: TYPE_TO_KIND[m.type] || null, nsfw: !!m.nsfw, tags: (m.tags || []).slice(0, 12),
    creator: m.creator?.username || null, url: `https://civitai.com/models/${m.id}`,
    license: { allowCommercialUse: m.allowCommercialUse, allowDerivatives: m.allowDerivatives, allowNoCredit: m.allowNoCredit, allowDifferentLicense: m.allowDifferentLicense },
    stats: { downloads: m.stats?.downloadCount, rating: m.stats?.rating },
    versions: (m.modelVersions || []).map((v) => ({
      id: v.id, name: v.name, baseModel: v.baseModel, baseModelType: v.baseModelType, trainedWords: v.trainedWords || [], earlyAccess: !!v.earlyAccessEndsAt || v.availability === 'EarlyAccess',
      files: (v.files || []).filter((f) => f.type === 'Model' || f.type === 'Pruned Model' || !f.type).map((f) => ({
        id: f.id, name: f.name, sizeMB: Math.round((f.sizeKB || 0) / 1024), format: f.metadata?.format || null, fp: f.metadata?.fp || null, size: f.metadata?.size || null,
        sha256: f.hashes?.SHA256 || null, downloadUrl: f.downloadUrl, scanned: f.virusScanResult || null, primary: !!f.primary,
      })),
    })),
  };
}

export async function search({ query = '', type = '', baseModel = '', sort = 'Most Downloaded', limit = 12, includeNsfw = false, token = '' } = {}) {
  const u = new URL(BASE + '/models');
  if (query) u.searchParams.set('query', query);
  if (type && SEARCH_TYPES.includes(type)) u.searchParams.set('types', type);
  if (baseModel) u.searchParams.set('baseModels', baseModel);
  u.searchParams.set('sort', sort); u.searchParams.set('limit', String(Math.min(30, limit)));
  u.searchParams.set('nsfw', includeNsfw ? 'true' : 'false'); // false = SFW-only listings
  const j = await getJson(u.href, token);
  return (j.items || []).map(summarizeModel).filter((m) => includeNsfw || !m.nsfw);
}
export async function getModel(id, token) { return summarizeModel(await getJson(`${BASE}/models/${Number(id)}`, token)); }
export async function byHash(sha256, token) { return getJson(`${BASE}/model-versions/by-hash/${encodeURIComponent(sha256)}`, token); }

// Download URL for a version file. The key is sent as a header, never put in a stored URL.
export function downloadRequest(file, token) {
  const u = new URL(file.downloadUrl);
  if (u.hostname !== 'civitai.com' && !u.hostname.endsWith('.civitai.com')) throw new Error('Unexpected download host');
  return { url: u.href, headers: { ...UA, ...auth(token) } };
}
