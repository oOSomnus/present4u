/* Present4U – presenter state machine. DOM-free; all collaborators are injected.
 *
 * deps = {
 *   adapter,                 // see adapter.js
 *   speaker,                 // see speaker.js (speak/pause/resume/cancel/getVoices/on)
 *   getSettings: () => settings,
 *   detectLanguage?: (text) => Promise<string>,
 *   docLang?: string,
 *   text, lang,              // modules (text.js, lang.js)
 *   clock?: { setTimeout, clearTimeout, now }
 * }
 *
 * States: off | reading | dwell | fragment | waiting | idle | paused | blocked
 *   idle    – narration is on, current slide finished, auto-advance is off (waiting for user)
 *   blocked – Chrome refused speech until the user interacts with the page
 */
(function (root) {
  'use strict';

  function Presenter(deps) {
    const { adapter, speaker, getSettings } = deps;
    const textMod = deps.text || (root.__present4u && root.__present4u.text);
    const langMod = deps.lang || (root.__present4u && root.__present4u.lang);
    const clock = deps.clock || { setTimeout: root.setTimeout.bind(root), clearTimeout: root.clearTimeout.bind(root), now: () => Date.now() };
    const detectLanguage = deps.detectLanguage || (() => Promise.resolve(''));

    const listeners = new Map();
    const emit = (t, d) => (listeners.get(t) || []).forEach((fn) => { try { fn(d); } catch (e) { console.error('[Present4U]', e); } });

    let on = false;          // narration mode enabled
    let once = false;        // one-off read in progress while narration is off
    let state = 'off';
    let pausedFrom = null;
    let token = 0;
    let wait = null;         // current pausable wait { timer, remaining, started, resolve }
    let currentLang = '';
    let blockedAction = null;

    function setState(s, extra) {
      state = s;
      if (extra && extra.lang) currentLang = extra.lang;
      emit('state', api.status());
    }

    /* ---- pausable waits ---- */
    function clearWait(result) {
      if (!wait) return;
      clock.clearTimeout(wait.timer);
      const w = wait;
      wait = null;
      w.resolve(result);
    }
    function sleep(ms) {
      clearWait(false);
      return new Promise((resolve) => {
        const w = { remaining: Math.max(0, ms), started: clock.now(), resolve, timer: null };
        w.timer = clock.setTimeout(() => { if (wait === w) { wait = null; resolve(true); } }, w.remaining);
        wait = w;
      });
    }
    function pauseWait() {
      if (!wait) return;
      clock.clearTimeout(wait.timer);
      wait.remaining = Math.max(0, wait.remaining - (clock.now() - wait.started));
      wait.timer = null;
    }
    function resumeWait() {
      if (!wait || wait.timer) return;
      const w = wait;
      w.started = clock.now();
      w.timer = clock.setTimeout(() => { if (wait === w) { wait = null; w.resolve(true); } }, w.remaining);
    }

    function cancelAll() {
      token++;
      clearWait(false);
      speaker.cancel();
      pausedFrom = null;
    }

    const s = () => getSettings();

    async function resolveLang(text, meta) {
      const st = s();
      let detected = '';
      if (!meta.lang && st.language === 'auto') {
        try {
          detected = await Promise.race([
            detectLanguage(text),
            new Promise((r) => clock.setTimeout(() => r(''), 600))
          ]);
        } catch (_) { detected = ''; }
      }
      return langMod.resolveLanguage({ explicit: meta.lang, setting: st.language, detected, docLang: deps.docLang });
    }

    function speechOpts(lang, meta) {
      return () => {
        const st = s();
        return {
          lang,
          voice: langMod.pickVoice(speaker.getVoices(), lang, st.voicePrefs),
          rate: meta.rate != null ? meta.rate : st.rate,
          pitch: meta.pitch != null ? meta.pitch : st.pitch,
          volume: st.volume
        };
      };
    }

    /** Read the current slide, then (if narrating with auto-advance) move on. */
    async function runSlide(oneOff) {
      const my = ++token;
      clearWait(false);
      const stale = () => my !== token;
      const st = s();
      const slide = adapter.getCurrentSlide();
      const meta = adapter.getMeta(slide);

      if (!oneOff && st.fragments === 'before') adapter.showAllFragments();

      const text = meta.skip ? '' : textMod.notesHtmlToText(adapter.getNotesHtml(slide));
      if (text) {
        const lang = await resolveLang(textMod.stripDirectives(text), meta);
        if (stale()) return;
        const segments = textMod.buildSegments(text, lang);
        setState('reading', { lang });
        const offChunk = oneOff ? null : speaker.on('chunk', (chunk) => {
          if (stale() || chunk.type !== 'speech') return;
          offChunk();
          prefetchNext(my);
        });
        let res;
        try {
          res = await speaker.speak(segments, speechOpts(lang, meta));
        } finally {
          offChunk?.();
        }
        if (stale()) return;
        if (!res.completed) {
          if (res.reason === 'not-allowed') {
            blockedAction = oneOff ? 'once' : 'start';
            setState('blocked');
            emit('needs-activation', {});
          }
          return;
        }
      } else if (!oneOff && on && s().autoAdvance && !meta.skip) {
        setState('dwell');
        if (!(await sleep(s().emptySlideDwell * 1000)) || stale()) return;
      }

      if (oneOff) {
        once = false;
        setState(on ? 'idle' : 'off');
        return;
      }
      await afterRead(my, meta);
    }

    /** Let the speaker synthesize the next slide in the background (Kokoro only). */
    async function prefetchNext(my) {
      if (typeof speaker.prefetch !== 'function' || !s().prefetchNext || typeof adapter.peekNextSlide !== 'function') return;
      try {
        const next = adapter.peekNextSlide();
        if (!next) return;
        const meta = adapter.getMeta(next);
        if (meta.skip) return;
        const text = textMod.notesHtmlToText(adapter.getNotesHtml(next));
        if (!text) return;
        const lang = await resolveLang(textMod.stripDirectives(text), meta);
        if (my !== token) return;
        speaker.prefetch(textMod.buildSegments(text, lang), lang);
      } catch (e) { console.warn('[Present4U] prefetch failed', e); }
    }

    /** Segments + language for every slide (whole-deck pre-generation). */
    async function deckPlan() {
      const out = [];
      const slides = typeof adapter.getAllSlides === 'function' ? adapter.getAllSlides() : [];
      for (let i = 0; i < slides.length; i++) {
        const slide = slides[i];
        const meta = adapter.getMeta(slide);
        if (meta.skip) continue;
        const text = textMod.notesHtmlToText(adapter.getNotesHtml(slide));
        if (!text) continue;
        const lang = await resolveLang(textMod.stripDirectives(text), meta);
        const heading = slide && slide.querySelector ? slide.querySelector('h1, h2, h3, h4') : null;
        const title = heading ? heading.textContent.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
        out.push({ slide: i + 1, title, lang, segments: textMod.buildSegments(text, lang) });
      }
      return out;
    }

    async function afterRead(my, meta) {
      const stale = () => my !== token;
      if (!on || stale()) return;
      if (!s().autoAdvance) { setState('idle'); return; }

      if (s().fragments === 'after') {
        let guard = 200;
        while (guard-- > 0 && adapter.hasNextFragment()) {
          setState('fragment');
          if (!(await sleep(s().fragmentDelay * 1000)) || stale()) return;
          if (!on || !s().autoAdvance) { setState(on ? 'idle' : 'off'); return; }
          if (!adapter.nextFragment()) break;
        }
      }

      if (adapter.isLastSlide() && !s().loop) {
        api.stop('end');
        emit('end', {});
        return;
      }

      setState('waiting');
      const pauseSec = meta && meta.skip ? 0 : meta && meta.pause != null ? meta.pause : s().pauseBetweenSlides;
      if (!(await sleep(pauseSec * 1000)) || stale()) return;
      if (!on || !s().autoAdvance) { setState(on ? 'idle' : 'off'); return; }

      const moved = adapter.isLastSlide() ? adapter.firstSlide() : adapter.nextSlide();
      if (!moved) { api.stop('end'); emit('end', {}); return; }
      runSlide(false);
    }

    /** Called after the slide changed (user navigation or our prev/next buttons). */
    function onMoved() {
      if (on) {
        cancelAll();
        runSlide(false);
      } else if (once) {
        cancelAll();
        once = false;
        setState('off');
      } else {
        emit('state', api.status());
      }
    }

    function navigate(move) {
      if (!move()) return false;
      onMoved();
      return true;
    }

    adapter.on('slidechanged', onMoved);

    speaker.on('chunk', (c) => emit('chunk', c));

    const api = {
      on(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
        return () => listeners.get(type).delete(fn);
      },

      status() {
        let slideNumber = 0, total = 0;
        try { slideNumber = adapter.getSlideNumber(); total = adapter.getTotalSlides(); } catch (_) { /* ignore */ }
        return { on, state, slideNumber, total, lang: currentLang, mode: adapter.mode, autoAdvance: !!s().autoAdvance, engine: speaker.engine || 'browser' };
      },

      get isOn() { return on; },
      get state() { return state; },

      start() {
        on = true;
        once = false;
        cancelAll();
        runSlide(false);
      },

      stop(reason) {
        on = false;
        once = false;
        cancelAll();
        setState('off', reason ? { reason } : undefined);
      },

      toggle() { if (on) api.stop(); else api.start(); },

      pause() {
        if (state === 'paused' || state === 'off' || state === 'idle' || state === 'blocked') return;
        pausedFrom = state;
        speaker.pause();
        pauseWait();
        setState('paused');
      },

      resume() {
        if (state !== 'paused') return;
        const from = pausedFrom;
        pausedFrom = null;
        speaker.resume();
        resumeWait();
        setState(from || 'reading');
      },

      togglePause() {
        if (state === 'paused') api.resume();
        else if (state === 'off' || state === 'idle' || state === 'blocked') api.playOrRead();
        else api.pause();
      },

      /** Main "play" action: start narration if off, re-read if idle, retry if blocked. */
      playOrRead() {
        if (state === 'blocked') return api.retryBlocked();
        if (!on) return api.start();
        if (state === 'idle') return api.readCurrent();
      },

      /** Read the current slide now. If narration is off, reads once without advancing. */
      readCurrent() {
        cancelAll();
        if (on) runSlide(false);
        else { once = true; runSlide(true); }
      },

      retryBlocked() {
        if (state !== 'blocked') return;
        if (blockedAction === 'once') api.readCurrent();
        else api.start();
      },

      next() { return navigate(() => adapter.nextSlide()); },
      prev() { return navigate(() => adapter.prevSlide()); },

      /** Call after settings change so mode switches take effect immediately. */
      settingsChanged(prev, next) {
        if (on && state === 'idle' && next.autoAdvance && !(prev && prev.autoAdvance)) {
          const my = ++token;
          afterRead(my, adapter.getMeta(adapter.getCurrentSlide()));
        } else {
          emit('state', api.status());
        }
      },

      deckPlan,

      destroy() {
        api.stop();
        listeners.clear();
      }
    };
    return api;
  }

  root.__present4u = root.__present4u || {};
  root.__present4u.Presenter = Presenter;
  if (typeof module !== 'undefined' && module.exports) module.exports = { Presenter };
})(typeof globalThis !== 'undefined' ? globalThis : this);
