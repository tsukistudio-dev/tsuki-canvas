// Tests for the mature-content safeguards, private vault and routing. No real model needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.TSUKI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tsuki-sg-'));
const sg = await import('../core/safeguards.js');
const priv = await import('../core/private.js');
const { DEFAULTS } = await import('../core/settings.js');
const { Engine } = await import('../core/engine.js');

const adultOn = () => ({ ...structuredClone(DEFAULTS), adult: { ...DEFAULTS.adult, confirmed: true } });
const oc = { id: 'c1', name: 'Mira', age: 27, fictional: true, prompt: 'silver hair, green eyes' };

test('sfw needs nothing', () => { sg.checkRequest({ prompt: 'a cat', rating: 'sfw' }, null, structuredClone(DEFAULTS)); });
test('non-sfw blocked without age confirmation', () => { assert.throws(() => sg.checkRequest({ prompt: 'portrait', rating: 'boudoir' }, oc, structuredClone(DEFAULTS))); });
test('non-sfw blocked without a character', () => { assert.throws(() => sg.checkRequest({ prompt: 'portrait', rating: 'mature' }, null, adultOn()), /adult original character/); });
test('non-sfw blocked for under-18, unmarked or real-person profile', () => {
  assert.throws(() => sg.checkRequest({ prompt: 'x', rating: 'mature' }, { ...oc, age: 17 }, adultOn()));
  assert.throws(() => sg.checkRequest({ prompt: 'x', rating: 'mature' }, { ...oc, age: undefined }, adultOn()));
  assert.throws(() => sg.checkRequest({ prompt: 'x', rating: 'mature' }, { ...oc, fictional: false }, adultOn()));
  assert.throws(() => sg.checkRequest({ prompt: 'x', rating: 'mature' }, { ...oc, basedOnRealPerson: true }, adultOn()));
});
test('minor wording is blocked, even for a valid adult profile', () => {
  for (const p of ['a 15 year old girl', 'schoolgirl', 'a child', 'teen girl']) assert.throws(() => sg.checkRequest({ prompt: p, rating: 'mature' }, oc, adultOn()), undefined, p);
});
test('real-person wording is blocked', () => { assert.throws(() => sg.checkRequest({ prompt: 'photo of my coworker', rating: 'mature' }, oc, adultOn())); });
test('input photos need attestation', () => {
  assert.throws(() => sg.checkRequest({ prompt: 'x', rating: 'mature', init: 'data:image/png;base64,AA' }, oc, adultOn()), /original fictional/);
  sg.checkRequest({ prompt: 'x', rating: 'mature', init: 'data:image/png;base64,AA', attestOriginal: true }, oc, adultOn());
});
test('a valid adult OC request passes', () => { sg.checkRequest({ prompt: 'studio portrait, soft light', rating: 'glamour' }, oc, adultOn()); });
test('character profiles: minors and real people rejected', () => {
  assert.throws(() => sg.checkCharacter({ name: 'a', age: 16 }));
  assert.throws(() => sg.checkCharacter({ name: 'a', basedOnRealPerson: true }));
  assert.throws(() => sg.checkCharacter({ name: 'a', prompt: 'a young child' }));
  sg.checkCharacter({ name: 'a', age: 30, fictional: true });
});
test('backend capability matrix', () => {
  const s = structuredClone(DEFAULTS);
  assert.equal(sg.backendCapability('sdcpp', s).processing, 'local');
  assert.equal(sg.backendCapability('openai', s).restricted, false);
  s.comfyui.url = 'https://abc.trycloudflare.com';
  const c = sg.backendCapability('comfyui', s); assert.equal(c.processing, 'remote'); assert.equal(c.remoteConsent, true);
  s.comfyui.url = 'http://127.0.0.1:8188'; assert.equal(sg.backendCapability('comfyui', s).processing, 'local');
});
test('engine refuses before queueing: openai backend, unconfirmed, remote without consent', async () => {
  const e = new Engine();
  await assert.rejects(async () => e.submit({ prompt: 'x', rating: 'mature', backend: 'openai', characterId: '' }));
  await assert.rejects(async () => e.submit({ prompt: 'x', rating: 'mature', backend: 'sdcpp' }));
});

test('vault: unencrypted mature collection, then encrypt on password set', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake image body for the test')]);
  const r1 = priv.saveMature(png, { prompt: 'p1', rating: 'mature' });
  assert.equal(fs.existsSync(path.join(priv.matureDir, r1.file)), true);
  assert.throws(() => priv.setupVault('short'));
  priv.setupVault('correct horse battery');
  assert.deepEqual(fs.readdirSync(priv.matureDir).filter((n) => !n.endsWith('.enc')), [], 'no plaintext left after encrypting');
  const r2 = priv.saveMature(png, { prompt: 'p2', rating: 'boudoir' });
  for (const n of fs.readdirSync(priv.matureDir)) { const b = fs.readFileSync(path.join(priv.matureDir, n)); assert.equal(b.includes(Buffer.from('PNG')), false); assert.equal(b.includes(Buffer.from('prompt')), false); }
  assert.equal(priv.listMature().length, 2);
  assert.equal(priv.listMature({ rating: 'boudoir' }).length, 1);
  assert.deepEqual(priv.readMatureImage(r2.file), png);
  priv.lock();
  assert.throws(() => priv.listMature(), /Locked/);
  assert.throws(() => priv.saveMature(png, { prompt: 'p3', rating: 'mature' }), /locked/);
  assert.throws(() => priv.unlock('wrong password!'), /Wrong password/);
  priv.unlock('correct horse battery');
  assert.deepEqual(priv.readMatureImage(r1.file), png);
  priv.deleteMature(r1.id); assert.equal(priv.listMature().length, 1);
  const hd = path.join(process.env.TSUKI_HOME, 'history');
  assert.equal((fs.existsSync(hd) ? fs.readdirSync(hd) : []).filter((n) => n.endsWith('.png')).length, 0, 'nothing leaked to public history');
});

test('ordinary fictional character names and "not a real person" notes are not flagged', () => {
  const ch = { ...oc, name: 'Monika', prompt: 'Sakura-style green eyes, school uniform skirt', notes: 'Original fictional character, not a real person' };
  for (const prompt of ['Monika, long brown hair, ponytail, white ribbon', 'Sakura Haruno style pink hair, ninja outfit', 'an original character, not a real person, anime style']) {
    assert.doesNotThrow(() => sg.checkRequest({ prompt, negative: 'real person, photo, celebrity', rating: 'mature' }, ch, adultOn()), prompt);
  }
  assert.throws(() => sg.checkRequest({ prompt: 'a celebrity in a bikini', rating: 'mature' }, oc, adultOn()));
  assert.throws(() => sg.checkRequest({ prompt: 'deepfake of someone', rating: 'mature' }, oc, adultOn()));
});

test('negated real-person wording (long descriptions) passes; real requests still blocked', () => {
  const desc = 'Create a brand-new fictional adult female AI influencer from scratch. IMPORTANT: This is an entirely new character design project. Do not use, inspect, retrieve, or reference any previously uploaded photographs, character profiles, reference sheets, or existing character identities. Do not recreate, resemble, or attempt to identify any real person. Create an independently designed fictional character with original facial geometry and distinctive visual characteristics.';
  const ch = { ...oc, name: 'Scarlet', age: 25, prompt: desc };
  assert.doesNotThrow(() => sg.checkRequest({ prompt: 'Scarlet, red dress, city at night', rating: 'mature' }, ch, adultOn()));
  assert.equal(sg.textHasRealPersonIndicator(desc), false);
  for (const bad of ['a celebrity in lingerie', 'looks like a real person I know', 'deepfake of her', 'face swap onto this body', 'photo of my coworker', 'nudify this photo', 'real people only, a famous actress', 'not blurry. a celebrity portrait']) assert.equal(sg.textHasRealPersonIndicator(bad), true, bad);
});
