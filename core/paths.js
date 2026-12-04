import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const DATA = process.env.TSUKI_HOME || path.join(os.homedir(), 'TsukiCanvas');
export const dirs = {
  data: DATA,
  models: path.join(DATA, 'models'),
  history: path.join(DATA, 'history'),
  tmp: path.join(DATA, 'tmp'),
  bin: path.join(DATA, 'bin'),
};
export const MODEL_KINDS = {
  checkpoints: 'checkpoints', // full checkpoints and GGUF diffusion models
  loras: 'loras',
  ipadapter: 'ipadapter',
  controlnet: 'controlnet',
  vae: 'vae',
  encoders: 'text_encoders',
  upscalers: 'upscalers',
  embeddings: 'embeddings',
};
export function ensureDirs(modelsDir) {
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const root = modelsDir || dirs.models;
  for (const k of Object.values(MODEL_KINDS)) fs.mkdirSync(path.join(root, k), { recursive: true });
}
export const files = {
  settings: path.join(DATA, 'settings.json'),
  characters: path.join(DATA, 'characters.json'),
  presets: path.join(DATA, 'presets.json'),
  modelNotes: path.join(DATA, 'model-notes.json'),
};
