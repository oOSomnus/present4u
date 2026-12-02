/* Present4U – routes speech to the local Kokoro engine or Chrome's built-in voices.
 *
 * RouterSpeaker exposes the same interface as Speaker (speak/pause/resume/cancel/getVoices/on),
 * so the presenter doesn't care which engine reads a slide. Per speak() call it picks Kokoro
 * when the engine setting is 'kokoro', the slide's language has an installed Kokoro pack and the
 * core model is installed; otherwise Chrome's voice. If Kokoro fails mid-slide, the rest of the
 * slide is read by Chrome so a slide is never silently skipped.
 *
 * KokoroProxy talks to the offscreen engine through the page bridge:
 *   send(op, payload) → Promise<{ ok, result | error }>, events via handleEvent(e).
 */
(function (root) {
  'use strict';

  function emitter() {
    const map = new Map();
    return {
      on(t, fn) { if (!map.has(t)) map.set(t, new Set()); map.get(t).add(fn); return () => map.get(t).delete(fn); },
      emit(t, d) { (map.get(t) || []).forEach((fn) => { try { fn(d); } catch (e) { console.error('[Present4U]', e); } }); }
    };
  }

  function KokoroProxy(deps) {
    const send = deps.send;
    const setT = deps.setTimeout || root.setTimeout.bind(root);
    const clearT = deps.clearTimeout || root.clearTimeout.bind(root);
    const WATCHDOG_MS = deps.watchdogMs || 120000;
    const em = emitter();
    let seq = 0;
    let cur = null;

    function finish(r, result) {
      if (!r || r.done) return;
      r.done = true;
      clearT(r.timer);
      if (cur === r) cur = null;
      r.resolve(result);
    }
    function arm(r) {
      clearT(r.timer);
      if (!r.paused) r.timer = setT(() => finish(r, { completed: false, reason: 'engine-error', index: r.index, message: 'Kokoro engine did not respond' }), WATCHDOG_MS);
    }

    return {
      on: em.on,
      speak(segments, opts) {
        if (cur) this.cancel();
        const runId = 'r' + Date.now().toString(36) + (++seq);
        return new Promise((resolve) => {
          const r = { runId, resolve, done: false, paused: false, index: 0, lang: opts.lang };
          cur = r;
          arm(r);
          Promise.resolve(send('speak', { runId, segments, lang: opts.lang, voice: opts.voice, rate: opts.rate, volume: opts.volume }))
            .then((res) => { if (!res || !res.ok) finish(r, { completed: false, reason: 'engine-error', index: 0, message: (res && res.error) || 'no response' }); })
            .catch((e) => finish(r, { completed: false, reason: 'engine-error', index: 0, message: String(e) }));
        });
      },
      handleEvent(e) {
        const r = cur;
        if (!r || !e || e.runId !== r.runId) return;
        arm(r);
        if (e.event === 'chunk') { r.index = e.index; em.emit('chunk', { type: 'speech', text: e.text, index: e.index, lang: r.lang, engine: 'kokoro' }); }
        else if (e.event === 'preparing') { r.index = e.index; em.emit('preparing', { index: e.index }); }
        else if (e.event === 'done') finish(r, { completed: !!e.completed, reason: e.reason || 'done' });
        else if (e.event === 'error') finish(r, { completed: false, reason: 'engine-error', index: e.index || 0, message: e.message });
      },
      pause() { const r = cur; if (!r || r.paused) return; r.paused = true; clearT(r.timer); send('pause', { runId: r.runId }); },
      resume() { const r = cur; if (!r || !r.paused) return; r.paused = false; arm(r); send('resume', { runId: r.runId }); },
      cancel() { const r = cur; if (!r) return; send('stop', { runId: r.runId }); finish(r, { completed: false, reason: 'cancelled' }); },
      update(live) { if (cur) send('update', live); },
      prefetch(items, extra) { return send('prefetch', Object.assign({ items, priority: 'low' }, extra || {})); },
      get busy() { return !!cur; }
    };
  }

  function RouterSpeaker(deps) {
    const { browser, kokoro, getSettings, getInstalled } = deps;
    const langMod = deps.lang || (root.__present4u && root.__present4u.lang);
    const em = emitter();
    let active = null;
    let lastRoute = { engine: 'browser' };

    browser.on('chunk', (c) => em.emit('chunk', Object.assign({ engine: 'browser' }, c)));
    browser.on('voices', (v) => em.emit('voices', v));
    kokoro.on('chunk', (c) => em.emit('chunk', c));
    kokoro.on('preparing', (p) => em.emit('preparing', p));

    function route(tag) {
      const st = getSettings();
      const inst = getInstalled() || {};
      const kl = langMod.kokoroLangFor(tag);
      const voices = kl && inst.langs && inst.langs[kl];
      if (st.engine === 'kokoro' && kl && inst.core && inst.core.length && voices && voices.length) {
        const pref = st.kokoroVoices && st.kokoroVoices[kl];
        return { engine: 'kokoro', lang: kl, voice: voices.includes(pref) ? pref : voices[0] };
      }
      return { engine: 'browser', lang: kl, reason: st.engine !== 'kokoro' ? 'setting' : !kl ? 'unsupported-language' : 'not-installed' };
    }

    const api = {
      on: em.on,
      route,
      get engine() { return active || lastRoute.engine; },
      get lastRoute() { return lastRoute; },
      getVoices: () => browser.getVoices(),
      refreshVoices: () => browser.refreshVoices && browser.refreshVoices(),
      needsActivation: () => browser.needsActivation(),
      get busy() { return browser.busy || kokoro.busy; },
      get paused() { return browser.paused; },

      async speak(segments, getOpts) {
        const o = getOpts();
        const r = route(o.lang);
        lastRoute = r;
        em.emit('route', r);
        if (r.engine === 'kokoro') {
          active = 'kokoro';
          const res = await kokoro.speak(segments, { lang: r.lang, voice: r.voice, rate: o.rate, volume: o.volume });
          if (res.reason !== 'engine-error') { active = null; return res; }
          em.emit('fallback', { message: res.message, index: res.index });
          lastRoute = { engine: 'browser', lang: r.lang, reason: 'engine-error' };
          em.emit('route', lastRoute);
          active = 'browser';
          const rest = segments.slice(res.index || 0);
          const out = await browser.speak(rest, getOpts);
          active = null;
          return out;
        }
        active = 'browser';
        const out = await browser.speak(segments, getOpts);
        active = null;
        return out;
      },
      pause() { if (active === 'kokoro') kokoro.pause(); else browser.pause(); },
      resume() { if (active === 'kokoro') kokoro.resume(); else browser.resume(); },
      cancel() { kokoro.cancel(); browser.cancel(); active = null; },
      /** Live rate/volume changes (Kokoro applies them to the playing sentence). */
      updateLive(live) { if (active === 'kokoro') kokoro.update(live); },
      /** Queue background synthesis of upcoming text when it will be read by Kokoro. */
      prefetch(segments, tag) {
        const r = route(tag);
        if (r.engine !== 'kokoro') return null;
        const items = segments.filter((s) => s.type === 'speech').map((s) => ({ text: s.text, lang: r.lang, voice: r.voice }));
        return items.length ? kokoro.prefetch(items) : null;
      }
    };
    return api;
  }

  const apiExports = { RouterSpeaker, KokoroProxy };
  root.__present4u = root.__present4u || {};
  root.__present4u.router = apiExports;
  if (typeof module !== 'undefined' && module.exports) module.exports = apiExports;
})(typeof globalThis !== 'undefined' ? globalThis : this);
