// Bundles the CPU build of stable-diffusion.cpp into ./bin so the installer works offline.
// GPU builds (CUDA/Vulkan) are downloaded at first run based on detected hardware.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pickAssets } from '../core/installer.js';
import { download } from '../core/downloader.js';

const platform = process.platform;
const rel = await (await fetch('https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/latest', { headers: { 'User-Agent': 'tsuki-canvas-build' } })).json();
const [asset] = pickAssets(rel.assets, platform, 'cpu');
if (!asset) throw new Error('No engine asset found');
console.log('Engine release', rel.tag_name, asset.name);
fs.mkdirSync('bin', { recursive: true });
const zip = path.join('bin', asset.name);
await download(asset.browser_download_url, zip, {});
if (platform === 'win32') execFileSync('tar', ['-xf', zip, '-C', 'bin']); else execFileSync('unzip', ['-o', '-q', zip, '-d', 'bin']);
fs.rmSync(zip);
fs.writeFileSync('bin/ENGINE_VERSION.txt', `${rel.tag_name}\nstable-diffusion.cpp (MIT) https://github.com/leejet/stable-diffusion.cpp\n`);
console.log(fs.readdirSync('bin').join('\n'));
