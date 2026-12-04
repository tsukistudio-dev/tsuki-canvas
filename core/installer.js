// Downloads the right stable-diffusion.cpp build for this machine's hardware (official upstream releases, MIT).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { dirs } from './paths.js';
import { download } from './downloader.js';

const API = 'https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/latest';

export function pickAssets(assets, platform, variant) {
  const names = assets.map((a) => a.name);
  const find = (re) => assets.find((a) => re.test(a.name));
  if (platform === 'win32') {
    const main = find(new RegExp(`bin-win-${variant === 'cuda12' ? 'cuda12' : variant}-x64\\.zip$`)) || find(/bin-win-cpu-x64\.zip$/);
    const extra = variant === 'cuda12' ? find(/^cudart-sd-bin-win-cu12-x64\.zip$/) : null;
    return [main, extra].filter(Boolean);
  }
  if (platform === 'linux') return [find(/bin-Linux-Ubuntu-[\d.]+-x86_64\.zip$/)].filter(Boolean);
  if (platform === 'darwin') return [find(/bin-Darwin-.*-arm64\.zip$/)].filter(Boolean);
  throw new Error(`No prebuilt engine for ${platform}. Names seen: ${names.slice(0, 5).join(', ')}`);
}

function extract(zip, dest) {
  return new Promise((resolve, reject) => {
    const [cmd, args] = process.platform === 'win32' ? ['tar', ['-xf', zip, '-C', dest]] : ['unzip', ['-o', '-q', zip, '-d', dest]];
    execFile(cmd, args, { windowsHide: true }, (e) => (e ? reject(new Error(`Extract failed: ${e.message}`)) : resolve()));
  });
}

export async function installEngine(variant, onProgress) {
  const r = await fetch(API, { headers: { 'User-Agent': 'TsukiCanvas' } });
  if (!r.ok) throw new Error(`Could not read engine releases: HTTP ${r.status}`);
  const rel = await r.json();
  const assets = pickAssets(rel.assets, process.platform, variant);
  if (!assets.length) throw new Error('No matching engine build in the latest release');
  const dest = path.join(dirs.bin, 'sd');
  fs.mkdirSync(dest, { recursive: true });
  for (const a of assets) {
    const zip = path.join(dirs.tmp, a.name);
    await download(a.browser_download_url, zip, { onProgress: (p) => onProgress?.({ ...p, file: a.name }) });
    await extract(zip, dest);
    fs.rmSync(zip, { force: true });
  }
  const exe = process.platform === 'win32' ? 'sd-cli.exe' : 'sd-cli';
  const found = [path.join(dest, exe), path.join(dest, 'bin', exe)].find((p) => fs.existsSync(p));
  if (!found) throw new Error('Engine archive did not contain sd-cli');
  if (process.platform !== 'win32') fs.chmodSync(found, 0o755);
  return { tag: rel.tag_name, bin: found };
}
