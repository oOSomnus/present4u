/* Present4U – MAIN-world bootstrap: detect reveal.js, wire presenter + panel + bridge. */
(function () {
  'use strict';
  // A previous copy may still be on the page (e.g. the extension was reloaded or updated while
  // the deck was open). Its connection to the extension is dead, so replace it instead of
  // bailing out — otherwise the deck could only be recognized again after reloading the page.
  const prev = window.__present4uInstance;
  if (prev && typeof prev.destroy === 'function') { try { prev.destroy(); } catch (_) { /* ignore */ } }
  const stale = document.getElementById('present4u-root');
  if (stale) stale.remove();
  if (window.__present4uLoaded && !prev && window.speechSynthesis) window.speechSynthesis.cancel();
  window.__present4uLoaded = true;
  const instance = { destroyed: false, cleanups: [], destroy() {
    instance.destroyed = true;
    instance.cleanups.splice(0).forEach((fn) => { try { fn(); } catch (_) { /* ignore */ } });
  } };
  window.__present4uInstance = instance;

  const P = window.__present4u;
  if (!P || !P.Presenter) return;
  if (/print-pdf/.test(location.search)) return; // reveal's PDF export mode

  /* ---------- bridge to the ISOLATED-world content script ---------- */
  const TAG = '__p4u';
  function toExt(type, payload) {
    window.postMessage({ [TAG]: true, dir: 'to-ext', type, payload }, '*');
  }
  const handlers = {};
  window.addEventListener('message', onMessage);
  instance.cleanups.push(() => window.removeEventListener('message', onMessage));
  function onMessage(e) {
    const d = e.data;
    if (e.source !== window || !d || d[TAG] !== true || d.dir !== 'to-page' || typeof d.type !== 'string') return;
    const h = handlers[d.type];
    if (h) h(d.payload);
  }

  let langReq = 0;
  const pendingLang = new Map();
  handlers['detect-lang-result'] = (p) => {
    if (!p || !pendingLang.has(p.id)) return;
    pendingLang.get(p.id)(typeof p.lang === 'string' ? p.lang : '');
    pendingLang.delete(p.id);
  };
  function detectLanguage(text) {
    return new Promise((resolve) => {
      const id = ++langReq;
      pendingLang.set(id, resolve);
      toExt('detect-lang', { id, text: String(text).slice(0, 2000) });
      setTimeout(() => { if (pendingLang.has(id)) { pendingLang.delete(id); resolve(''); } }, 1000);
    });
  }

  /* ---------- deck detection ---------- */
  const started = Date.now();
  let initialised = false;
  let readyHooked = false;

  function tryInit() {
    if (initialised || instance.destroyed) return true;
    const slides = document.querySelector('.reveal .slides');
    if (!slides) return false;
    const R = window.Reveal;
    if (R && typeof R.getCurrentSlide === 'function') {
      const ready = typeof R.isReady === 'function' ? R.isReady() : !!R.getCurrentSlide();
      if (ready && R.getCurrentSlide()) { init(P.adapter.RevealAdapter(R)); return true; }
      if (!readyHooked && typeof (R.on || R.addEventListener) === 'function') {
        readyHooked = true;
        (R.on || R.addEventListener).call(R, 'ready', () => setTimeout(tryInit, 0));
      }
      return false;
    }
    // No global Reveal (ES-module setup): wait a moment in case it appears, then use the DOM.
    if (Date.now() - started > 2500 && slides.querySelector(':scope > section.present')) {
      init(P.adapter.DomAdapter(document));
      return true;
    }
    return false;
  }

  (function poll(delay) {
    if (instance.destroyed || tryInit()) return;
    if (Date.now() - started > 30000) return; // not a reveal.js page
    setTimeout(() => poll(Math.min(delay * 1.4, 2000)), delay);
  })(250);

  /* ---------- main ---------- */
  function init(adapter) {
    initialised = true;
    const S = P.settings;
    let settings = S.mergeSettings({});

    let installed = {};
    let ttsSeq = 0;
    const ttsPending = new Map();
    handlers['tts-reply'] = (p) => {
      const fn = p && ttsPending.get(p.reqId);
      if (!fn) return;
      ttsPending.delete(p.reqId);
      fn(p.response || { ok: false, error: 'no response' });
    };
    /** Request to the offscreen Kokoro engine through the bridge. */
    function ttsRequest(op, payload) {
      return new Promise((resolve) => {
        const reqId = ++ttsSeq;
        ttsPending.set(reqId, resolve);
        toExt('tts', Object.assign({ op, reqId }, payload || {}));
        setTimeout(() => { if (ttsPending.has(reqId)) { ttsPending.delete(reqId); resolve({ ok: false, error: 'timeout' }); } }, 60000);
      });
    }

    const browserSpeaker = P.Speaker();
    const kokoro = P.router.KokoroProxy({ send: ttsRequest });
    handlers['tts-event'] = (e) => kokoro.handleEvent(e);
    const speaker = P.router.RouterSpeaker({
      browser: browserSpeaker,
      kokoro,
      getSettings: () => settings,
      getInstalled: () => installed,
      lang: P.lang
    });
    const presenter = P.Presenter({
      adapter,
      speaker,
      getSettings: () => settings,
      detectLanguage,
      docLang: document.documentElement.lang || navigator.language,
      text: P.text,
      lang: P.lang
    });

    function applySettings(next) {
      const prev = settings;
      settings = next;
      panel.renderSettings();
      presenter.settingsChanged(prev, next);
      if (prev.rate !== next.rate || prev.volume !== next.volume) speaker.updateLive({ rate: next.rate, volume: next.volume });
    }

    /** Local, immediate update + persist through the bridge. */
    function setSettings(patch) {
      patch = Object.assign({}, patch);
      if (patch.tonePreset && patch.tonePreset !== 'custom') {
        Object.assign(patch, S.applyTonePreset(patch.tonePreset));
      } else if ('rate' in patch || 'pitch' in patch) {
        const rate = 'rate' in patch ? patch.rate : settings.rate;
        const pitch = 'pitch' in patch ? patch.pitch : settings.pitch;
        patch.tonePreset = S.detectPreset(rate, pitch);
      }
      applySettings(S.mergeSettings(patch, settings));
      const persisted = Object.assign({}, patch);
      if (patch.voicePrefs) persisted.voicePrefs = settings.voicePrefs;
      toExt('set-settings', persisted);
    }

    const panel = P.Panel({
      presenter,
      speaker,
      getSettings: () => settings,
      setSettings,
      openSettings: () => toExt('open-settings'),
      langMod: P.lang,
      getInstalled: () => installed,
      router: speaker
    });

    handlers.settings = (stored) => applySettings(S.mergeSettings(stored || {}));
    handlers['kokoro-installed'] = (inst) => { installed = inst || {}; panel.renderSettings(); };

    speaker.on('preparing', () => panel.showPreparing(true));
    speaker.on('chunk', () => panel.showPreparing(false));
    speaker.on('route', (r) => panel.renderRoute(r));
    speaker.on('fallback', (f) => {
      panel.showPreparing(false);
      panel.showNotice('Kokoro could not read this slide (' + (f.message || 'error') + '). Using the Chrome voice instead.');
    });

    /** Everything Kokoro will read in this deck, for the deck audio window. */
    async function deckPlanCommand() {
      const deck = { title: document.title || location.pathname.split('/').pop() || 'deck', url: location.href.replace(/#.*$/, '') };
      try {
        const plan = await presenter.deckPlan();
        const items = [];
        const titles = {};
        for (const { slide, title, lang, segments } of plan) {
          const r = speaker.route(lang);
          if (r.engine !== 'kokoro') continue;
          for (const seg of segments) {
            if (seg.type !== 'speech') continue;
            items.push({ slide, text: seg.text, lang: r.lang, voice: r.voice });
            titles[slide] = title;
          }
        }
        const error = items.length ? null
          : settings.engine !== 'kokoro' ? 'The voice engine is set to Chrome. Switch to Kokoro first.'
          : 'No slide in this deck is in an installed Kokoro language.';
        toExt('deck-plan', { deck, items, titles, error });
      } catch (e) {
        toExt('deck-plan', { deck, items: [], titles: {}, error: String(e && e.message || e) });
      }
    }

    let statusTimer = null;
    function pushStatus() {
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => toExt('status', presenter.status()), 50);
    }

    presenter.on('state', (st) => { panel.renderStatus(st); pushStatus(); });
    presenter.on('chunk', (c) => panel.showCaption(c));
    presenter.on('needs-activation', () => {
      panel.showToast();
      // Any click on the page grants activation; retry then.
      const retry = () => {
        document.removeEventListener('pointerdown', retry, true);
        setTimeout(() => presenter.retryBlocked(), 0);
      };
      document.addEventListener('pointerdown', retry, true);
    });

    const commands = {
      'toggle-narration': () => presenter.toggle(),
      'start': () => { if (!presenter.isOn) presenter.start(); },
      'stop': () => presenter.stop(),
      'pause-resume': () => presenter.togglePause(),
      'read-current': () => presenter.readCurrent(),
      'next': () => presenter.next(),
      'prev': () => presenter.prev(),
      'toggle-auto-advance': () => setSettings({ autoAdvance: !settings.autoAdvance }),
      'toggle-panel': () => setSettings({ showPanel: !settings.showPanel }),
      'status': () => pushStatus(),
      'deck-plan': () => deckPlanCommand()
    };
    handlers.command = (p) => {
      const fn = p && commands[p.name];
      if (fn) fn(p.args);
    };

    window.addEventListener('pagehide', () => speaker.cancel());
    instance.cleanups.push(() => {
      presenter.destroy();
      speaker.cancel();
      panel.destroy();
      if (adapter.destroy) adapter.destroy();
    });

    toExt('hello', { mode: adapter.mode });
    pushStatus();
    console.info(`[Present4U] reveal.js deck detected (${adapter.mode} mode).`);
  }
})();
