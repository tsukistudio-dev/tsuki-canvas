import os from 'node:os';
import { execFile } from 'node:child_process';

function run(cmd, args, timeout = 5000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

async function nvidia() {
  const out = await run('nvidia-smi', ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits']);
  return out.split('\n').filter(Boolean).map((l) => {
    const [name, mem, driver] = l.split(',').map((s) => s.trim());
    return { vendor: 'nvidia', name, vramMB: Number(mem) || 0, driver };
  });
}

async function windowsGpus() {
  const out = await run('powershell', ['-NoProfile', '-Command',
    'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress'], 8000);
  if (!out.trim()) return [];
  try {
    let j = JSON.parse(out);
    if (!Array.isArray(j)) j = [j];
    return j.map((g) => ({
      vendor: /nvidia/i.test(g.Name) ? 'nvidia' : /amd|radeon/i.test(g.Name) ? 'amd' : /intel/i.test(g.Name) ? 'intel' : 'other',
      name: g.Name,
      vramMB: g.AdapterRAM ? Math.round(g.AdapterRAM / 1048576) : 0, // WMI caps at 4 GB for >4 GB cards
    }));
  } catch { return []; }
}

async function linuxGpus() {
  const out = await run('sh', ['-c', 'lspci 2>/dev/null | grep -i -E "vga|3d|display"']);
  return out.split('\n').filter(Boolean).map((l) => ({
    vendor: /nvidia/i.test(l) ? 'nvidia' : /amd|ati/i.test(l) ? 'amd' : /intel/i.test(l) ? 'intel' : 'other',
    name: l.replace(/^.*: /, ''), vramMB: 0,
  }));
}

export async function detectHardware() {
  const cpus = os.cpus();
  let gpus = await nvidia();
  if (!gpus.length) gpus = process.platform === 'win32' ? await windowsGpus() : process.platform === 'linux' ? await linuxGpus() : [];
  const info = {
    platform: process.platform,
    arch: process.arch,
    cpu: { model: cpus[0]?.model || 'unknown', threads: cpus.length },
    ramMB: Math.round(os.totalmem() / 1048576),
    freeRamMB: Math.round(os.freemem() / 1048576),
    gpus,
  };
  info.recommendation = recommend(info);
  return info;
}

// Turns detected hardware into a concrete plan: which sd.cpp build, memory flags, size limits, model advice.
export function recommend(h) {
  const nv = h.gpus.find((g) => g.vendor === 'nvidia');
  const anyGpu = h.gpus.find((g) => g.vendor !== 'other' || g.vramMB);
  const vram = nv?.vramMB || 0;
  const r = { sdcppVariant: 'cpu', flags: [], maxSide: 512, tier: 'cpu', advice: [] };
  if (nv) { r.sdcppVariant = 'cuda12'; r.tier = vram >= 12000 ? 'high' : vram >= 6000 ? 'mid' : 'low'; }
  else if (anyGpu && h.platform === 'win32') { r.sdcppVariant = 'vulkan'; r.tier = 'low'; }
  if (r.tier === 'cpu') {
    r.flags = ['--vae-tiling'];
    r.maxSide = h.ramMB >= 8000 ? 768 : 512;
    r.advice.push('No usable GPU found. CPU inference works with SD 1.5 class models and few-step models (SD-Turbo, SDXL-Turbo, LCM).');
    r.advice.push(h.ramMB < 4000 ? 'Low RAM: use a Q4 GGUF model and keep images at 512x512 or smaller.' : 'Use Q4/Q8 GGUF models to keep RAM use down.');
  } else if (r.tier === 'low') {
    r.flags = ['--offload-to-cpu', '--vae-tiling', '--clip-on-cpu'];
    r.maxSide = 768;
    r.advice.push('Low VRAM mode on: weights offloaded to system RAM, VAE tiled, text encoder on CPU. Prefer Q4/Q5 GGUF.');
  } else if (r.tier === 'mid') {
    r.flags = ['--vae-tiling', '--diffusion-fa'];
    r.maxSide = 1024;
    r.advice.push('SDXL at Q8/Q5 and FLUX at Q4 GGUF are realistic.');
  } else {
    r.flags = ['--diffusion-fa'];
    r.maxSide = 1536;
    r.advice.push('Enough VRAM for SDXL in fp16 and FLUX at Q8.');
  }
  return r;
}
