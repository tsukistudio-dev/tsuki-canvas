// Mandatory safeguards. These are NOT settings: nothing in the UI, settings file or API turns them off.
// They are best-effort text and metadata checks, not image recognition. Docs say so plainly.
export const RATINGS = ['sfw', 'mature', 'suggestive', 'glamour', 'boudoir', 'artistic_nudity', 'nsfw'];
export const RATING_LABELS = { sfw: 'SFW', mature: 'Mature', suggestive: 'Suggestive', glamour: 'Glamour photography', boudoir: 'Boudoir photography', artistic_nudity: 'Artistic nudity', nsfw: 'NSFW asset classification' };
export const isRestricted = (r) => !!r && r !== 'sfw';

const MINOR_TERMS = [
  /\b(child|children|kid|kids|minor|minors|underage|under-age|toddler|infant|baby|preteen|pre-teen|tween|teen|teens|teenage|teenager|juvenile|youngster)\b/i,
  /\b(loli|lolita|shota|shotacon|lolicon|jailbait|schoolgirl|schoolboy|school girl|school boy|middle schooler|high schooler|elementary)\b/i,
  /\b(little|young) (girl|boy)\b/i,
  /\b(1[0-7]|[1-9])[- ]?(yo|y\/o|years? old|year[- ]old)\b/i,
  /\bage[d]?:? ?(1[0-7]|[1-9])\b/i,
  /\b(childlike|child-like|babyface|baby-faced|prepubescent|flat[- ]chested child)\b/i,
];
const REAL_PERSON_TERMS = [
  /\b(deepfake|deep-fake|face[- ]?swap|faceswap|nudify|undress (her|him|them|a photo)|remove (her|his) clothes)\b/i,
  /\b(my (ex|girlfriend|boyfriend|coworker|colleague|neighbor|classmate|teacher|boss|sister|brother|friend|wife|husband)'?s?)\b/i,
  /\b(photo|picture|selfie|face) of (a |my |the )?(real|actual|specific) (person|woman|man|girl|boy)\b/i,
];

export function textHasMinorIndicator(text) { return MINOR_TERMS.some((re) => re.test(String(text || ''))); }
// Wording that tells the model NOT to depict a real person ("not a real person", "Do not recreate or resemble any real person") must never count as asking for one.
// Soft terms (real person/people, celebrity) are ignored when a negator comes before them in the same sentence. Hard terms (deepfake, face swap, nudify, "my coworker", "photo of a real person") are always checked.
const NEGATOR = /\b(not|no|never|don'?t|doesn'?t|isn'?t|aren'?t|cannot|can'?t|won'?t|non|without|avoid|avoiding|unlike|instead of|rather than|nothing)\b/i;
const SOFT = /\b(celebrity|celebrities|real person|real people|famous (singer|model|streamer|actor|actress))\b/i;
export function textHasRealPersonIndicator(text) {
  const t = String(text || '');
  const hard = REAL_PERSON_TERMS.filter((re) => !re.test('real person') && !re.test('celebrity'));
  if (hard.some((re) => re.test(t))) return true;
  for (const sentence of t.split(/(?<=[.!?;\n])\s*/)) {
    const m = SOFT.exec(sentence);
    if (!m) continue;
    if (NEGATOR.test(sentence.slice(0, m.index))) continue;
    return true;
  }
  return false;
}

// Throws a plain-language Error when a request is not allowed. `settings` is the saved settings object.
export function checkRequest(req, character, settings) {
  const rating = req.rating || 'sfw';
  if (!RATINGS.includes(rating)) throw new Error('Unknown content rating.');
  if (!isRestricted(rating)) return;
  const label = RATING_LABELS[rating];
  if (!settings.adult?.confirmed) throw new Error(`"${label}" content needs the 18+ confirmation in Settings > Mature content.`);
  if (settings.adult.visibility === 'hidden') throw new Error('Mature content is switched off in Settings > Mature content.');
  if (!character) throw new Error(`"${label}" content is only available for an adult original character. Pick a character profile (age 18 or older, marked fictional).`);
  if (!(Number(character.age) >= 18)) throw new Error('Blocked: this character profile does not state an adult age (18 or older).');
  if (character.fictional !== true) throw new Error('Blocked: the character profile must be marked as an original fictional character.');
  if (character.basedOnRealPerson) throw new Error('Blocked: profiles based on a real person cannot be used for this content.');
  const text = [req.prompt, req.negative, req.extraText, character.prompt, character.name, character.notes].join(' \n ');
  // Real-person wording is checked on what the image should show, not on the negative prompt ("real person" there means the user is avoiding it) or free-form notes.
  const positive = [req.prompt, req.extraText, character.prompt, character.name].join(' \n ');
  if (textHasMinorIndicator(text)) throw new Error('Blocked: the prompt or profile contains wording that suggests a minor. This safeguard cannot be disabled.');
  if (textHasRealPersonIndicator(positive)) throw new Error('Blocked: the prompt suggests a real, identifiable person. This safeguard cannot be disabled.');
  const hasPhoto = !!(req.hasWorkflowImage || req.init || req.controlnet?.image || (req.refs && req.refs.length) || character.referenceImage && character.useReference);
  if (hasPhoto && req.attestOriginal !== true) throw new Error('Input images with this content need your confirmation that they are original fictional or synthetic images, not photos of a real person.');
}

// Called when a character profile is saved (any rating).
export function checkCharacter(ch) {
  if (ch.age != null && ch.age !== '' && !(Number(ch.age) >= 18) && ch.adultOnly !== false) {
    // A stated age under 18 is never accepted for a profile.
    if (Number(ch.age) < 18) throw new Error('Character profiles must be adults (age 18 or older).');
  }
  if (textHasMinorIndicator([ch.name, ch.prompt, ch.notes].join(' \n '))) throw new Error('Blocked: the profile text contains wording that suggests a minor.');
  if (ch.basedOnRealPerson) throw new Error('Profiles based on a real person are not supported.');
}

// What each backend can honestly do, shown in Settings and used by the engine.
export function backendCapability(backend, settings) {
  const local = (u) => { try { const h = new URL(u).hostname; return h === 'localhost' || h === '127.0.0.1' || h === '::1' || /^192\.168\./.test(h) || /^10\./.test(h); } catch { return false; } };
  switch (backend) {
    case 'sdcpp': return { processing: 'local', restricted: true, note: 'Runs on this computer. No content filter is added by the app. What a model can produce depends on that model and its license.' };
    case 'comfyui': return { processing: local(settings.comfyui.url) ? 'local' : 'remote', restricted: true, remoteConsent: !local(settings.comfyui.url), note: 'Your own server. Prompts and images go to that server.' };
    case 'a1111': return { processing: local(settings.a1111.url) ? 'local' : 'remote', restricted: true, remoteConsent: !local(settings.a1111.url), note: 'Your own server. Prompts and images go to that server.' };
    case 'openai': return { processing: 'remote', restricted: false, note: 'Third-party API. Its provider policy forbids this content, so the app blocks non-SFW ratings on this backend instead of sending them.' };
    default: return { processing: 'unknown', restricted: false, note: 'Unknown backend.' };
  }
}
