const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../extension/content/core/lang.js');
const S = require('../extension/content/core/settings.js');

test('normalizeLang', () => {
  assert.equal(L.normalizeLang('en_us'), 'en-US');
  assert.equal(L.normalizeLang('ZH-hant-tw'), 'zh-Hant-TW');
  assert.equal(L.normalizeLang(''), '');
});

test('resolveLanguage order: explicit > fixed setting > detected > doc', () => {
  assert.equal(L.resolveLanguage({ explicit: 'ja-JP', setting: 'en-US', detected: 'fr', docLang: 'de' }), 'ja-JP');
  assert.equal(L.resolveLanguage({ setting: 'en-GB', detected: 'fr', docLang: 'de' }), 'en-GB');
  assert.equal(L.resolveLanguage({ setting: 'auto', detected: 'fr', docLang: 'de' }), 'fr');
  assert.equal(L.resolveLanguage({ setting: 'auto', detected: 'und', docLang: 'de-DE' }), 'de-DE');
  assert.equal(L.resolveLanguage({ setting: 'auto' }), 'en-US');
});

test('resolveLanguage prefers the more specific doc lang when bases match', () => {
  assert.equal(L.resolveLanguage({ setting: 'auto', detected: 'en', docLang: 'en-GB' }), 'en-GB');
  assert.equal(L.resolveLanguage({ setting: 'auto', detected: 'zh-TW', docLang: 'zh' }), 'zh-TW');
});

const voices = [
  { voiceURI: 'a', name: 'Microsoft David', lang: 'en-US', default: false },
  { voiceURI: 'b', name: 'Google US English', lang: 'en-US', default: false },
  { voiceURI: 'c', name: 'Google UK English Female', lang: 'en-GB', default: false },
  { voiceURI: 'd', name: 'Google 普通话（中国大陆）', lang: 'zh-CN', default: false },
  { voiceURI: 'e', name: 'Google 日本語', lang: 'ja-JP', default: false }
];

test('pickVoice: preference, exact, base fallbacks', () => {
  assert.equal(L.pickVoice(voices, 'en-US', {}).voiceURI, 'b'); // Google ranked above others
  assert.equal(L.pickVoice(voices, 'en-US', { 'en-US': 'a' }).voiceURI, 'a');
  assert.equal(L.pickVoice(voices, 'en-AU', { en: 'c' }).voiceURI, 'c');
  assert.equal(L.pickVoice(voices, 'en-AU', {}).voiceURI, 'b');
  assert.equal(L.pickVoice(voices, 'zh', {}).voiceURI, 'd');
  assert.equal(L.pickVoice(voices, 'ko-KR', {}), null);
  assert.equal(L.pickVoice(voices, 'en-US', { 'en-US': 'missing' }).voiceURI, 'b');
  assert.equal(L.pickVoice([], 'en', {}), null);
});

test('mergeSettings clamps, validates enums and ignores junk', () => {
  const s = S.mergeSettings({ rate: 9, pitch: -1, fragments: 'bogus', autoAdvance: 0, language: 'zh-CN', foo: 1, pauseBetweenSlides: 'x' });
  assert.equal(s.rate, 2);
  assert.equal(s.pitch, 0);
  assert.equal(s.fragments, 'after');
  assert.equal(s.autoAdvance, false);
  assert.equal(s.language, 'zh-CN');
  assert.equal(s.pauseBetweenSlides, S.DEFAULTS.pauseBetweenSlides);
  assert.ok(!('foo' in s));
  assert.equal(S.mergeSettings({ language: '<script>' }).language, 'auto');
});

test('mergeSettings merges and deletes voicePrefs without mutating defaults', () => {
  const a = S.mergeSettings({ voicePrefs: { en: 'x', ja: 'y' } });
  const b = S.mergeSettings({ voicePrefs: { en: null } }, a);
  assert.deepEqual(b.voicePrefs, { ja: 'y' });
  assert.deepEqual(a.voicePrefs, { en: 'x', ja: 'y' });
  assert.deepEqual(S.DEFAULTS.voicePrefs, {});
});

test('tone presets', () => {
  assert.deepEqual(S.applyTonePreset('calm'), { tonePreset: 'calm', rate: 0.85, pitch: 0.9 });
  assert.equal(S.applyTonePreset('nope'), null);
  assert.equal(S.detectPreset(1, 1), 'neutral');
  assert.equal(S.detectPreset(1.1, 1), 'custom');
});

test('mergeSettings validates kokoroThreads as a whole number from 0 (auto) to 64', () => {
  assert.equal(S.DEFAULTS.kokoroThreads, 0);
  assert.equal(S.mergeSettings({ kokoroThreads: 6 }).kokoroThreads, 6);
  assert.equal(S.mergeSettings({ kokoroThreads: '3.6' }).kokoroThreads, 4);
  assert.equal(S.mergeSettings({ kokoroThreads: -2 }).kokoroThreads, 0);
  assert.equal(S.mergeSettings({ kokoroThreads: 500 }).kokoroThreads, 64);
  assert.equal(S.mergeSettings({ kokoroThreads: 'x' }).kokoroThreads, 0);
});
