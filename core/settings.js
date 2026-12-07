import fs from 'node:fs';
import { files, dirs } from './paths.js';

export const DEFAULTS = {
  backend: 'sdcpp', // sdcpp | comfyui | a1111 | openai
  modelsDir: '',
  sdcpp: { bin: '', threads: 0, extraArgs: '' },
  comfyui: { url: 'http://127.0.0.1:8188', authHeader: '' },
  a1111: { url: 'http://127.0.0.1:7860', authHeader: '' },
  openai: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-image-1' },
  hfToken: '',
  civitaiToken: '',
  adult: { confirmed: false, confirmedAt: 0, visibility: 'blurred', blurThumbnails: true, allowRemote: false }, // visibility: hidden | blurred | visible
  lowVram: 'auto', // auto | on | off
  defaults: { width: 512, height: 512, steps: 20, cfg: 7, sampler: 'euler_a', seed: -1, negative: '' },
  setup: { startedAt: 0, starterId: '' }, // first-run model download
};

function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' ? merge(a[k], v) : v;
  }
  return out;
}

export function loadSettings() {
  try {
    return merge(DEFAULTS, JSON.parse(fs.readFileSync(files.settings, 'utf8')));
  } catch {
    return structuredClone(DEFAULTS);
  }
}
export function saveSettings(patch) {
  const next = merge(loadSettings(), patch);
  fs.mkdirSync(dirs.data, { recursive: true });
  fs.writeFileSync(files.settings, JSON.stringify(next, null, 2));
  return next;
}
// Never send secrets back to the UI in clear.
export function publicSettings(s) {
  const c = structuredClone(s);
  if (c.openai.apiKey) c.openai.apiKey = '********';
  if (c.hfToken) c.hfToken = '********';
  if (c.civitaiToken) c.civitaiToken = '********';
  for (const k of ['comfyui', 'a1111']) if (c[k].authHeader) c[k].authHeader = '********';
  return c;
}
export function stripMasked(patch) {
  const p = structuredClone(patch);
  const walk = (o) => { for (const [k, v] of Object.entries(o)) { if (v === '********') delete o[k]; else if (v && typeof v === 'object') walk(v); } };
  walk(p);
  return p;
}
