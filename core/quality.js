// Quality presets: what settings actually make a model produce a good image.
// The generic defaults in settings.js are only a safety net. These are per architecture, and the UI
// applies them the moment a model is picked, so the first image is a good one rather than the fastest.

export const NEGATIVE_SD = 'lowres, worst quality, low quality, blurry, jpeg artifacts, bad anatomy, bad hands, extra fingers, deformed, watermark, signature, text, cropped';
export const NEGATIVE_SDXL = 'lowres, worst quality, low quality, blurry, jpeg artifacts, bad anatomy, bad hands, extra fingers, deformed, disfigured, watermark, signature, text, cropped, out of frame';

export const FAMILY_PRESETS = {
  sd1: { width: 512, height: 512, steps: 28, cfg: 7, sampler: 'dpm++2m', negative: NEGATIVE_SD, clipSkip: 0, why: 'SD 1.5 class: 512px, 28 steps, CFG 7, DPM++ 2M, with a negative prompt' },
  sdxl: { width: 1024, height: 1024, steps: 30, cfg: 6, sampler: 'dpm++2m', negative: NEGATIVE_SDXL, clipSkip: 0, why: 'SDXL class: 1024px, 30 steps, CFG 6, DPM++ 2M, with a negative prompt' },
  sd3: { width: 1024, height: 1024, steps: 28, cfg: 4.5, sampler: 'euler', negative: '', clipSkip: 0, why: 'SD3 class: 1024px, 28 steps, CFG 4.5' },
  flux: { width: 1024, height: 1024, steps: 4, cfg: 1, sampler: 'euler', negative: '', clipSkip: 0, why: 'FLUX schnell: 4 steps, CFG 1, no negative prompt (it is distilled to ignore one)' },
  sd2: { width: 768, height: 768, steps: 28, cfg: 7, sampler: 'euler_a', negative: NEGATIVE_SD, clipSkip: 0, why: 'SD 2.x class: 768px, 28 steps, CFG 7' },
  unknown: { width: 768, height: 768, steps: 24, cfg: 7, sampler: 'euler_a', negative: NEGATIVE_SD, clipSkip: 0, why: 'Architecture not identified: middle-of-the-road settings' },
};

// The detector can come back empty (a GGUF it could not parse, a file it has never seen). The file
// name is a weak hint, but it is much better than handing an SDXL file the generic preset: that is
// what made a good checkpoint produce a mediocre image.
export function inferFamily(family, name = '') {
  if (family && family !== 'unknown' && FAMILY_PRESETS[family]) return family;
  const n = String(name || '').toLowerCase();
  if (/flux|schnell/.test(n)) return 'flux';
  if (/sdxl|xl[-_.]|pony|illustrious|noob|realvis|juggernaut|dreamshaper-xl|ponyxl/.test(n)) return 'sdxl';
  if (/sd3|sd_3/.test(n)) return 'sd3';
  if (/sd2|v2-1|512-base-ema/.test(n)) return 'sd2';
  if (/sd15|sd1\.5|v1-5|bk-sdm|stable-diffusion-v1|sd_1|tiny|turbo|inpaint/.test(n)) return 'sd1';
  return 'unknown';
}

// Turbo, LCM, Lightning, Hyper and tiny distilled models want very few steps and almost no guidance.
const FAST = /(turbo|lightning|hyper|lcm|schnell|tiny|bk-sdm)/i;

export function suggestFor({ family = 'unknown', name = '', hw } = {}) {
  const fam = inferFamily(family, name);
  const p = { ...FAMILY_PRESETS[fam] };
  let why = p.why;
  if (FAST.test(name) && fam !== 'flux') {
    p.steps = 6; p.cfg = 1.5; p.sampler = 'euler_a';
    why = `${fam === 'sdxl' ? 'SDXL' : 'SD'} Turbo/LCM-class model: 6 steps, CFG 1.5 (it is distilled for that)`;
  }
  const maxSide = hw?.recommendation?.maxSide || 0;
  if (maxSide && Math.max(p.width, p.height) > maxSide) {
    const s = Math.max(256, Math.floor(maxSide / 64) * 64);
    p.width = s; p.height = s;
    why += `, reduced to ${s}px because this computer is comfortable up to ${maxSide}px`;
  }
  if (hw?.recommendation?.tier === 'cpu' && (fam === 'sdxl' || fam === 'flux')) {
    why += '. On CPU this model takes many minutes per image; a GPU is what makes it pleasant.';
  }
  return { family: fam, ...p, why };
}
