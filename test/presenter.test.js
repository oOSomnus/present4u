const test = require('node:test');
const assert = require('node:assert/strict');
const { Presenter } = require('../extension/content/core/presenter.js');
const text = require('../extension/content/core/text.js');
const lang = require('../extension/content/core/lang.js');
const S = require('../extension/content/core/settings.js');

/* ---------------- fakes ---------------- */

function makeClock() {
  let t = 0;
  let id = 0;
  const timers = new Map();
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    now: () => t,
    setTimeout(fn, ms) { const i = ++id; timers.set(i, { fn, at: t + Math.max(0, ms || 0) }); return i; },
    clearTimeout(i) { timers.delete(i); },
    /** Advance virtual time, running timers in order and letting promises settle in between. */
    async advance(ms) {
      const end = t + ms;
      await flush();
      for (;;) {
        let next = null;
        for (const [i, tm] of timers) if (tm.at <= end && (!next || tm.at < next[1].at)) next = [i, tm];
        if (!next) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].fn();
        await flush();
      }
      t = end;
      await flush();
    }
  };
}

function makeAdapter(slides) {
  const listeners = new Set();
  const a = {
    mode: 'fake',
    i: 0,
    shown: slides.map(() => 0),
    log: [],
    on(type, fn) { if (type === 'slidechanged') listeners.add(fn); return () => listeners.delete(fn); },
    getCurrentSlide: () => a.i,
    getNotesHtml: (i) => slides[i].notes || '',
    getMeta: (i) => Object.assign({ lang: '', rate: null, pitch: null, skip: false, pause: null }, slides[i].meta),
    getSlideNumber: () => a.i + 1,
    getTotalSlides: () => slides.length,
    isLastSlide: () => a.i === slides.length - 1,
    hasNextFragment: () => a.shown[a.i] < (slides[a.i].fragments || 0),
    nextFragment() { if (!a.hasNextFragment()) return false; a.shown[a.i]++; a.log.push(`frag${a.i}.${a.shown[a.i]}`); return true; },
    showAllFragments() { a.shown[a.i] = slides[a.i].fragments || 0; a.log.push(`all${a.i}`); },
    nextSlide() { if (a.i >= slides.length - 1) return false; a.i++; a.log.push(`go${a.i}`); return true; },
    prevSlide() { if (a.i === 0) return false; a.i--; a.log.push(`go${a.i}`); return true; },
    firstSlide() { if (a.i === 0) return false; a.i = 0; a.log.push('go0'); return true; },
    /** Simulate the user navigating with the keyboard. */
    userGoTo(i) { a.i = i; a.log.push(`user${i}`); listeners.forEach((fn) => fn({ slide: i, manual: true })); }
  };
  return a;
}

function makeSpeaker(clock, opts) {
  opts = opts || {};
  let run = null;
  const chunkListeners = new Set();
  const sp = {
    spoken: [],   // texts in order
    optsSeen: [],
    cancels: 0,
    voices: [{ voiceURI: 'en', name: 'Google US English', lang: 'en-US' }, { voiceURI: 'zh', name: 'Google 普通话', lang: 'zh-CN' }],
    getVoices: () => sp.voices,
    on(type, fn) {
      if (type === 'chunk') chunkListeners.add(fn);
      return () => chunkListeners.delete(fn);
    },
    emitChunk(chunk) { chunkListeners.forEach((fn) => fn(chunk)); },
    speak(segments, getOpts) {
      sp.cancel();
      if (opts.notAllowed && opts.notAllowed()) return Promise.resolve({ completed: false, reason: 'not-allowed' });
      return new Promise((resolve) => {
        const words = segments.filter((s) => s.type === 'speech');
        words.forEach((s) => sp.spoken.push(s.text));
        sp.optsSeen.push(getOpts());
        const dur = words.length * 1000 + segments.filter((s) => s.type === 'pause').reduce((n, s) => n + s.ms, 0);
        const r = { resolve, remaining: dur, started: clock.now(), timer: null, paused: false };
        r.timer = clock.setTimeout(() => { run = null; resolve({ completed: true }); }, dur);
        run = r;
      });
    },
    pause() { if (!run || run.paused) return; run.paused = true; clock.clearTimeout(run.timer); run.remaining -= clock.now() - run.started; },
    resume() {
      if (!run || !run.paused) return;
      const r = run; r.paused = false; r.started = clock.now();
      r.timer = clock.setTimeout(() => { run = null; r.resolve({ completed: true }); }, r.remaining);
    },
    cancel() { if (run) { sp.cancels++; clock.clearTimeout(run.timer); const r = run; run = null; r.resolve({ completed: false, reason: 'cancelled' }); } },
    get busy() { return !!run; }
  };
  return sp;
}

function setup(slides, settingsPatch, extra) {
  const clock = makeClock();
  const adapter = makeAdapter(slides);
  const speaker = makeSpeaker(clock, extra && extra.speaker);
  let settings = S.mergeSettings(Object.assign({ pauseBetweenSlides: 1, emptySlideDwell: 2, fragmentDelay: 0.5 }, settingsPatch));
  const states = [];
  const p = Presenter({
    adapter, speaker, clock, text, lang,
    getSettings: () => settings,
    detectLanguage: (extra && extra.detectLanguage) || (() => Promise.resolve('')),
    docLang: 'en-US'
  });
  p.on('state', (s) => states.push(s.state));
  let ended = false;
  p.on('end', () => { ended = true; });
  return {
    clock, adapter, speaker, p, states,
    get ended() { return ended; },
    set(patch) { const prev = settings; settings = S.mergeSettings(patch, settings); p.settingsChanged(prev, settings); }
  };
}

const deck = () => [
  { notes: 'Slide one.' },
  { notes: 'Slide two.' },
  { notes: 'Slide three.' }
];

/* ---------------- tests ---------------- */

test('auto-advances through the deck and stops at the end', async () => {
  const t = setup(deck());
  t.p.start();
  await t.clock.advance(20000);
  assert.deepEqual(t.speaker.spoken, ['Slide one.', 'Slide two.', 'Slide three.']);
  assert.deepEqual(t.adapter.log, ['go1', 'go2']);
  assert.equal(t.p.state, 'off');
  assert.equal(t.ended, true);
});

test('waits pauseBetweenSlides before advancing', async () => {
  const t = setup(deck(), { pauseBetweenSlides: 3 });
  t.p.start();
  await t.clock.advance(1000 + 2900); // speech 1s + 2.9s
  assert.equal(t.adapter.i, 0);
  assert.equal(t.p.state, 'waiting');
  await t.clock.advance(200);
  assert.equal(t.adapter.i, 1);
});

test('with auto-advance off it reads once and waits for the user', async () => {
  const t = setup(deck(), { autoAdvance: false });
  t.p.start();
  await t.clock.advance(10000);
  assert.equal(t.adapter.i, 0);
  assert.equal(t.p.state, 'idle');
  assert.deepEqual(t.speaker.spoken, ['Slide one.']);
  t.adapter.userGoTo(2);
  await t.clock.advance(5000);
  assert.deepEqual(t.speaker.spoken, ['Slide one.', 'Slide three.']);
  assert.equal(t.p.state, 'idle');
});

test('manual navigation interrupts current reading and reads the new slide', async () => {
  const t = setup([{ notes: 'A long first slide. With two sentences.' }, { notes: 'Second.' }, { notes: 'Third.' }]);
  t.p.start();
  await t.clock.advance(500);
  t.adapter.userGoTo(1);
  await t.clock.advance(1000);
  assert.ok(t.speaker.cancels >= 1);
  assert.equal(t.speaker.spoken.at(-1), 'Second.');
  await t.clock.advance(1100);
  assert.equal(t.adapter.i, 2, 'continues auto-advancing from the slide the user picked');
});

test('slides without notes dwell, then advance', async () => {
  const t = setup([{ notes: '' }, { notes: 'Two.' }]);
  t.p.start();
  await t.clock.advance(100);
  assert.equal(t.p.state, 'dwell');
  await t.clock.advance(1800);
  assert.equal(t.adapter.i, 0);
  await t.clock.advance(1200); // dwell 2s + pause 1s
  assert.equal(t.adapter.i, 1);
});

test('skipped slides are not read and advance without pause', async () => {
  const t = setup([{ notes: 'Skip me.', meta: { skip: true } }, { notes: 'Two.' }]);
  t.p.start();
  await t.clock.advance(10);
  assert.equal(t.adapter.i, 1);
  assert.deepEqual(t.speaker.spoken, ['Two.']);
});

test("fragments 'after' are stepped after reading, before moving on", async () => {
  const t = setup([{ notes: 'Frag slide.', fragments: 2 }, { notes: 'Next.' }]);
  t.p.start();
  await t.clock.advance(1000 + 500 + 500 + 1000 + 10);
  assert.deepEqual(t.adapter.log, ['frag0.1', 'frag0.2', 'go1']);
});

test("fragments 'before' are all shown when the slide starts", async () => {
  const t = setup([{ notes: 'Frag slide.', fragments: 2 }, { notes: 'Next.' }], { fragments: 'before' });
  t.p.start();
  await t.clock.advance(10);
  assert.deepEqual(t.adapter.log, ['all0']);
  await t.clock.advance(2100);
  assert.deepEqual(t.adapter.log, ['all0', 'go1', 'all1']);
});

test('pause and resume during the between-slides wait', async () => {
  const t = setup(deck(), { pauseBetweenSlides: 2 });
  t.p.start();
  await t.clock.advance(1500); // speech done at 1s, waiting 0.5s so far
  t.p.pause();
  assert.equal(t.p.state, 'paused');
  await t.clock.advance(10000);
  assert.equal(t.adapter.i, 0, 'does not advance while paused');
  t.p.resume();
  assert.equal(t.p.state, 'waiting');
  await t.clock.advance(1400);
  assert.equal(t.adapter.i, 0);
  await t.clock.advance(200);
  assert.equal(t.adapter.i, 1);
});

test('pause and resume during speech', async () => {
  const t = setup(deck());
  t.p.start();
  await t.clock.advance(500);
  t.p.pause();
  await t.clock.advance(5000);
  assert.equal(t.adapter.i, 0);
  t.p.resume();
  assert.equal(t.p.state, 'reading');
  await t.clock.advance(600 + 1000);
  assert.equal(t.adapter.i, 1);
});

test('loop goes back to the first slide', async () => {
  const t = setup([{ notes: 'One.' }, { notes: 'Two.' }], { loop: true });
  t.p.start();
  await t.clock.advance(2000 + 2000 + 100);
  assert.deepEqual(t.adapter.log, ['go1', 'go0']);
  assert.equal(t.p.isOn, true);
  t.p.stop();
});

test('readCurrent while off reads once without advancing', async () => {
  const t = setup(deck());
  t.p.readCurrent();
  await t.clock.advance(10000);
  assert.deepEqual(t.speaker.spoken, ['Slide one.']);
  assert.equal(t.adapter.i, 0);
  assert.equal(t.p.state, 'off');
});

test('manual navigation while off does not read', async () => {
  const t = setup(deck());
  t.adapter.userGoTo(1);
  await t.clock.advance(5000);
  assert.deepEqual(t.speaker.spoken, []);
});

test('turning auto-advance on while idle continues the deck', async () => {
  const t = setup(deck(), { autoAdvance: false });
  t.p.start();
  await t.clock.advance(3000);
  assert.equal(t.p.state, 'idle');
  t.set({ autoAdvance: true });
  await t.clock.advance(1100);
  assert.equal(t.adapter.i, 1);
});

test('turning auto-advance off during the wait stops before moving', async () => {
  const t = setup(deck(), { pauseBetweenSlides: 2 });
  t.p.start();
  await t.clock.advance(1500);
  t.set({ autoAdvance: false });
  await t.clock.advance(5000);
  assert.equal(t.adapter.i, 0);
  assert.equal(t.p.state, 'idle');
});

test('stop cancels everything', async () => {
  const t = setup(deck());
  t.p.start();
  await t.clock.advance(500);
  t.p.stop();
  await t.clock.advance(10000);
  assert.equal(t.adapter.i, 0);
  assert.equal(t.p.state, 'off');
});

test('blocked speech reports needs-activation and can be retried', async () => {
  let blocked = true;
  const t = setup(deck(), {}, { speaker: { notAllowed: () => blocked } });
  let asked = 0;
  t.p.on('needs-activation', () => asked++);
  t.p.start();
  await t.clock.advance(100);
  assert.equal(t.p.state, 'blocked');
  assert.equal(asked, 1);
  blocked = false;
  t.p.retryBlocked();
  await t.clock.advance(100);
  assert.equal(t.p.state, 'reading');
  t.p.stop();
});

test('per-slide overrides and detected language reach the speaker', async () => {
  const t = setup(
    [{ notes: '你好。', meta: { rate: 1.4 } }, { notes: 'Hola.', meta: { lang: 'es-ES' } }],
    { rate: 0.9 },
    { detectLanguage: (s) => Promise.resolve(/[一-鿿]/.test(s) ? 'zh-CN' : 'en') }
  );
  t.p.start();
  await t.clock.advance(5000);
  const [first, second] = t.speaker.optsSeen;
  assert.equal(first.lang, 'zh-CN');
  assert.equal(first.voice.voiceURI, 'zh');
  assert.equal(first.rate, 1.4);
  assert.equal(second.lang, 'es-ES');
  assert.equal(second.voice, null);
  assert.equal(second.rate, 0.9);
});

test('prev/next buttons move and read while on', async () => {
  const t = setup(deck(), { autoAdvance: false });
  t.p.start();
  await t.clock.advance(2000);
  t.p.next();
  await t.clock.advance(2000);
  t.p.prev();
  await t.clock.advance(2000);
  assert.deepEqual(t.speaker.spoken, ['Slide one.', 'Slide two.', 'Slide one.']);
  assert.equal(t.p.next(), true);
  t.p.stop();
});

test('prefetches the next slide once the first sentence starts playing', async () => {
  const t = setup([{ notes: 'One.' }, { notes: 'Two. Three.' }], { autoAdvance: false });
  const pre = [];
  t.speaker.prefetch = (segments, lang) => pre.push({ texts: segments.map((s) => s.text), lang });
  t.adapter.peekNextSlide = () => (t.adapter.i + 1 < 2 ? t.adapter.i + 1 : null);
  t.p.start();
  await t.clock.advance(50);
  assert.deepEqual(pre, []);
  t.speaker.emitChunk({ type: 'pause', index: 0 });
  await t.clock.advance(50);
  assert.deepEqual(pre, []);
  t.speaker.emitChunk({ type: 'speech', index: 1 });
  t.speaker.emitChunk({ type: 'speech', index: 2 });
  await t.clock.advance(50);
  assert.deepEqual(pre, [{ texts: ['Two.', 'Three.'], lang: 'en-US' }]);
  t.p.stop();
});

test('deckPlan lists every slide with notes and its language', async () => {
  const t = setup([{ notes: 'One.' }, { notes: '' }, { notes: 'Skip.', meta: { skip: true } }, { notes: 'Hola.', meta: { lang: 'es-ES' } }]);
  t.adapter.getAllSlides = () => [0, 1, 2, 3];
  const plan = await t.p.deckPlan();
  assert.deepEqual(plan.map((p) => [p.lang, p.segments.map((s) => s.text)]), [['en-US', ['One.']], ['es-ES', ['Hola.']]]);
});
