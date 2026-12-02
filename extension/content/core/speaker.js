/* Present4U – speechSynthesis wrapper.
 *
 * - Speaks a list of segments ({type:'speech',text} | {type:'pause',ms}) one utterance per chunk.
 * - Reads voice/rate/pitch/volume via a callback before every chunk, so live changes apply from
 *   the next sentence.
 * - Pause = cancel the current utterance and re-speak that sentence on resume (reliable across
 *   local and network voices, unlike speechSynthesis.pause()).
 * - Works around Chrome quirks: GC'd utterances never firing onend (we hold references),
 *   network voices cutting out after ~15 s (keep-alive pause/resume), and stuck utterances
 *   (watchdog).
 */
(function (root) {
  'use strict';

  function Speaker(env) {
    env = env || {};
    const synth = env.synth || root.speechSynthesis;
    const Utt = env.Utterance || root.SpeechSynthesisUtterance;
    const setT = env.setTimeout || root.setTimeout.bind(root);
    const clearT = env.clearTimeout || root.clearTimeout.bind(root);
    const setI = env.setInterval || root.setInterval.bind(root);
    const clearI = env.clearInterval || root.clearInterval.bind(root);
    const now = env.now || (() => Date.now());
    const nav = env.navigator || root.navigator;

    const listeners = { voices: new Set(), chunk: new Set() };
    const emit = (t, d) => listeners[t].forEach((fn) => { try { fn(d); } catch (e) { console.error('[Present4U]', e); } });

    let voices = [];
    function refreshVoices() {
      voices = (synth && synth.getVoices && synth.getVoices()) || [];
      emit('voices', voices);
    }
    if (synth) {
      if (synth.addEventListener) synth.addEventListener('voiceschanged', refreshVoices);
      else synth.onvoiceschanged = refreshVoices;
      refreshVoices();
    }

    const alive = new Set(); // strong refs to in-flight utterances (Chrome GC bug)
    let run = null;

    function needsActivation() {
      return !!(nav && nav.userActivation && !nav.userActivation.hasBeenActive);
    }

    function finish(r, completed, reason) {
      if (r.done) return;
      r.done = true;
      clearT(r.timer); clearI(r.keepAlive); clearT(r.watchdog);
      if (run === r) run = null;
      r.resolve({ completed, reason: reason || (completed ? 'done' : 'cancelled') });
    }

    function step(r) {
      if (r !== run || r.done || r.paused) return;
      if (r.idx >= r.segments.length) return finish(r, true);
      const seg = r.segments[r.idx];
      if (seg.type === 'pause') {
        if (r.pauseRemaining == null) r.pauseRemaining = seg.ms;
        r.pauseStarted = now();
        emit('chunk', { type: 'pause', ms: seg.ms, index: r.idx });
        r.timer = setT(() => {
          r.pauseRemaining = null;
          r.idx++;
          step(r);
        }, r.pauseRemaining);
        return;
      }
      speakChunk(r, seg.text);
    }

    function speakChunk(r, text) {
      const opts = r.getOpts() || {};
      const u = new Utt(text);
      if (opts.lang) u.lang = opts.lang;
      if (opts.voice) u.voice = opts.voice;
      u.rate = opts.rate != null ? opts.rate : 1;
      u.pitch = opts.pitch != null ? opts.pitch : 1;
      u.volume = opts.volume != null ? opts.volume : 1;
      alive.add(u);

      let settled = false;
      const cleanup = () => {
        alive.delete(u);
        clearI(r.keepAlive); clearT(r.watchdog);
      };
      const done = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (r !== run || r.done || r.paused) return;
        if (err === 'not-allowed') return finish(r, false, 'not-allowed');
        if (err && err !== 'interrupted' && err !== 'canceled') console.warn('[Present4U] speech error:', err);
        r.idx++;
        step(r);
      };
      u.onstart = () => emit('chunk', { type: 'speech', text, index: r.idx, lang: u.lang });
      u.onend = () => done(null);
      u.onerror = (e) => done(e && e.error);

      if (synth.paused) synth.resume();
      synth.speak(u);

      if (opts.voice && opts.voice.localService === false) {
        r.keepAlive = setI(() => {
          if (synth.speaking && !r.paused) { synth.pause(); synth.resume(); }
        }, 10000);
      }
      const rate = Math.max(0.1, u.rate);
      const budget = Math.max(10000, (text.length * 150) / rate + 8000);
      r.watchdog = setT(() => {
        if (settled) return;
        settled = true;
        cleanup();
        synth.cancel();
        if (r !== run || r.done || r.paused) return;
        r.idx++;
        setT(() => step(r), 100);
      }, budget);
    }

    const api = {
      getVoices: () => voices.slice(),
      refreshVoices,
      on(type, fn) { listeners[type].add(fn); return () => listeners[type].delete(fn); },
      needsActivation,
      get busy() { return !!run && !run.done; },
      get paused() { return !!run && run.paused; },

      /**
       * Speak segments. getOpts() → { lang, voice, rate, pitch, volume } is read per chunk.
       * Resolves { completed: boolean, reason }.
       */
      speak(segments, getOpts) {
        const wasBusy = !!(synth && (synth.speaking || synth.pending));
        api.cancel();
        return new Promise((resolve) => {
          const r = { segments: segments || [], getOpts: getOpts || (() => ({})), idx: 0, resolve, paused: false, done: false };
          if (needsActivation() && r.segments.some((s) => s.type === 'speech')) {
            return resolve({ completed: false, reason: 'not-allowed' });
          }
          run = r;
          if (wasBusy) {
            // Chrome can drop an utterance queued in the same tick as cancel().
            r.timer = setT(() => step(r), 80);
          } else {
            step(r);
          }
        });
      },

      pause() {
        const r = run;
        if (!r || r.done || r.paused) return;
        r.paused = true;
        clearT(r.timer);
        if (r.segments[r.idx] && r.segments[r.idx].type === 'pause' && r.pauseRemaining != null) {
          r.pauseRemaining = Math.max(0, r.pauseRemaining - (now() - r.pauseStarted));
        }
        synth.cancel();
      },

      resume() {
        const r = run;
        if (!r || r.done || !r.paused) return;
        r.paused = false;
        setT(() => step(r), 60);
      },

      cancel() {
        const r = run;
        if (r && !r.done) finish(r, false, 'cancelled');
        if (synth && (synth.speaking || synth.pending || synth.paused)) synth.cancel();
      }
    };
    return api;
  }

  root.__present4u = root.__present4u || {};
  root.__present4u.Speaker = Speaker;
  if (typeof module !== 'undefined' && module.exports) module.exports = { Speaker };
})(typeof globalThis !== 'undefined' ? globalThis : this);
