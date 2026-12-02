const test = require('node:test');
const assert = require('node:assert/strict');
const { RouterSpeaker, KokoroProxy } = require('../extension/content/core/router-speaker.js');
const lang = require('../extension/content/core/lang.js');
const S = require('../extension/content/core/settings.js');

function fakeBrowser() {
  const listeners = {};
  const b = {
    calls: [],
    on(t, fn) { (listeners[t] ||= []).push(fn); },
    getVoices: () => [],
    needsActivation: () => false,
    speak(segments) { b.calls.push(segments.map((s) => s.text || s.ms)); return Promise.resolve({ completed: true }); },
    pause() { b.paused = true; }, resume() { b.paused = false; }, cancel() { b.cancelled = (b.cancelled || 0) + 1; },
    busy: false
  };
  return b;
}

function fakeKokoro(result) {
  const listeners = {};
  const k = {
    calls: [], prefetched: [], updates: [],
    on(t, fn) { (listeners[t] ||= []).push(fn); },
    emit(t, d) { (listeners[t] || []).forEach((fn) => fn(d)); },
    speak(segments, opts) { k.calls.push({ segments, opts }); return Promise.resolve(typeof result === 'function' ? result() : result); },
    prefetch(items) { k.prefetched.push(items); return Promise.resolve({ ok: true }); },
    update(l) { k.updates.push(l); },
    pause() {}, resume() {}, cancel() { k.cancelled = (k.cancelled || 0) + 1; },
    busy: false
  };
  return k;
}

const segs = [{ type: 'speech', text: 'One.' }, { type: 'speech', text: 'Two.' }, { type: 'speech', text: 'Three.' }];
const installed = { core: ['q8'], langs: { 'en-us': ['af_heart', 'am_michael'], zh: ['zf_xiaobei'] } };

function setup({ engine = 'kokoro', inst = installed, kokoroResult = { completed: true, reason: 'done' }, voices = {} } = {}) {
  const browser = fakeBrowser();
  const kokoro = fakeKokoro(kokoroResult);
  const settings = S.mergeSettings({ engine, kokoroVoices: voices });
  const r = RouterSpeaker({ browser, kokoro, getSettings: () => settings, getInstalled: () => inst, lang });
  return { r, browser, kokoro };
}
const opts = (l) => () => ({ lang: l, rate: 1.2, volume: 0.8 });

test('kokoroLangFor maps BCP-47 tags to packs', () => {
  assert.equal(lang.kokoroLangFor('en-US'), 'en-us');
  assert.equal(lang.kokoroLangFor('en-GB'), 'en-gb');
  assert.equal(lang.kokoroLangFor('en'), 'en-us');
  assert.equal(lang.kokoroLangFor('zh-TW'), 'zh');
  assert.equal(lang.kokoroLangFor('pt-PT'), 'pt-br');
  assert.equal(lang.kokoroLangFor('ja-JP'), 'ja');
  assert.equal(lang.kokoroLangFor('ko-KR'), null);
  assert.equal(lang.kokoroLangFor('de'), null);
});

test('installed Kokoro language is read by Kokoro with the preferred voice', async () => {
  const { r, browser, kokoro } = setup({ voices: { 'en-us': 'am_michael' } });
  const res = await r.speak(segs, opts('en-US'));
  assert.equal(res.completed, true);
  assert.equal(browser.calls.length, 0);
  assert.deepEqual(kokoro.calls[0].opts, { lang: 'en-us', voice: 'am_michael', rate: 1.2, volume: 0.8 });
});

test('preferred voice that is not installed falls back to the first installed one', async () => {
  const { r, kokoro } = setup({ voices: { 'en-us': 'af_bella' } });
  await r.speak(segs, opts('en-US'));
  assert.equal(kokoro.calls[0].opts.voice, 'af_heart');
});

test('language without an installed pack uses Chrome', async () => {
  const { r, browser, kokoro } = setup();
  await r.speak(segs, opts('ja-JP'));
  assert.equal(kokoro.calls.length, 0);
  assert.equal(browser.calls.length, 1);
  assert.equal(r.lastRoute.reason, 'not-installed');
});

test('language Kokoro cannot speak uses Chrome', async () => {
  const { r, browser } = setup();
  await r.speak(segs, opts('ko-KR'));
  assert.equal(browser.calls.length, 1);
  assert.equal(r.lastRoute.reason, 'unsupported-language');
});

test('engine setting "browser" always uses Chrome', async () => {
  const { r, browser, kokoro } = setup({ engine: 'browser' });
  await r.speak(segs, opts('en-US'));
  assert.equal(kokoro.calls.length, 0);
  assert.equal(browser.calls.length, 1);
});

test('no core model installed uses Chrome', async () => {
  const { r, browser } = setup({ inst: { core: [], langs: installed.langs } });
  await r.speak(segs, opts('en-US'));
  assert.equal(browser.calls.length, 1);
});

test('Kokoro failure mid-slide: the rest of the slide is read by Chrome', async () => {
  const { r, browser } = setup({ kokoroResult: { completed: false, reason: 'engine-error', index: 1, message: 'boom' } });
  const fallbacks = [];
  r.on('fallback', (f) => fallbacks.push(f));
  const res = await r.speak(segs, opts('en-US'));
  assert.equal(res.completed, true);
  assert.deepEqual(browser.calls[0], ['Two.', 'Three.']);
  assert.equal(fallbacks[0].message, 'boom');
});

test('cancelled Kokoro run is not re-read by Chrome', async () => {
  const { r, browser } = setup({ kokoroResult: { completed: false, reason: 'cancelled' } });
  const res = await r.speak(segs, opts('en-US'));
  assert.equal(res.completed, false);
  assert.equal(browser.calls.length, 0);
});

test('prefetch only forwards Kokoro languages', () => {
  const { r, kokoro } = setup();
  r.prefetch(segs, 'zh-CN');
  r.prefetch(segs, 'ko-KR');
  assert.equal(kokoro.prefetched.length, 1);
  assert.deepEqual(kokoro.prefetched[0][0], { text: 'One.', lang: 'zh', voice: 'zf_xiaobei' });
});

test('KokoroProxy resolves on done, maps errors and emits captions', async () => {
  const sent = [];
  const p = KokoroProxy({ send: (op, payload) => { sent.push({ op, payload }); return Promise.resolve({ ok: true }); } });
  const chunks = [];
  p.on('chunk', (c) => chunks.push(c.text));
  const run = p.speak(segs, { lang: 'en-us', voice: 'af_heart', rate: 1, volume: 1 });
  const runId = sent[0].payload.runId;
  p.handleEvent({ runId: 'other', event: 'chunk', text: 'ignored' });
  p.handleEvent({ runId, event: 'chunk', index: 0, text: 'One.' });
  p.handleEvent({ runId, event: 'done', completed: true, reason: 'completed' });
  assert.deepEqual(await run, { completed: true, reason: 'completed' });
  assert.deepEqual(chunks, ['One.']);

  const run2 = p.speak(segs, { lang: 'en-us', voice: 'af_heart' });
  const id2 = sent.at(-1).payload.runId;
  p.handleEvent({ runId: id2, event: 'error', index: 2, message: 'model missing' });
  assert.deepEqual(await run2, { completed: false, reason: 'engine-error', index: 2, message: 'model missing' });
});

test('KokoroProxy: send failure and watchdog produce engine-error', async () => {
  const p = KokoroProxy({ send: () => Promise.resolve({ ok: false, error: 'no offscreen' }) });
  const r1 = await p.speak(segs, { lang: 'en-us', voice: 'af_heart' });
  assert.equal(r1.reason, 'engine-error');
  let fire;
  const q = KokoroProxy({ send: () => Promise.resolve({ ok: true }), setTimeout: (fn) => { fire = fn; return 1; }, clearTimeout: () => {} });
  const pending = q.speak(segs, { lang: 'en-us', voice: 'af_heart' });
  fire();
  assert.equal((await pending).reason, 'engine-error');
});

test('KokoroProxy cancel sends stop and resolves cancelled', async () => {
  const sent = [];
  const p = KokoroProxy({ send: (op, payload) => { sent.push(op); return Promise.resolve({ ok: true }); } });
  const run = p.speak(segs, { lang: 'en-us', voice: 'af_heart' });
  p.cancel();
  assert.equal((await run).reason, 'cancelled');
  assert.ok(sent.includes('stop'));
});
