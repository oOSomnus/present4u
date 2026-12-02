/* Present4U – ISOLATED-world bridge between the page (MAIN world) and the extension. */
(function () {
  'use strict';
  if (window.__present4uBridge) return;
  window.__present4uBridge = true;

  const TAG = '__p4u';
  const KEY = 'settings';
  let deckDetected = false;
  let lastStatus = null;

  // After the extension is reloaded or updated, this script keeps running in already-open tabs
  // but every chrome.* call throws ("Extension context invalidated"). Do nothing until the page
  // is refreshed.
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch (_) { return false; } };

  function toPage(type, payload) {
    window.postMessage({ [TAG]: true, dir: 'to-page', type, payload }, '*');
  }

  function sendSettings() {
    chrome.storage.sync.get(KEY, (r) => toPage('settings', (r && r[KEY]) || {}));
    chrome.storage.local.get('kokoroInstalled', (r) => toPage('kokoro-installed', (r && r.kokoroInstalled) || {}));
  }

  // Debounced persistence so slider drags don't exceed storage.sync write quotas.
  let pending = null;
  let timer = null;
  function persist(patch) {
    pending = Object.assign(pending || {}, patch);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const p = pending;
      pending = null;
      if (!alive()) return;
      chrome.storage.sync.get(KEY, (r) => {
        const merged = Object.assign({}, (r && r[KEY]) || {}, p);
        chrome.storage.sync.set({ [KEY]: merged });
      });
    }, 400);
  }

  function safeSend(msg) {
    try { chrome.runtime.sendMessage(msg, () => void chrome.runtime.lastError); } catch (_) { /* extension reloaded */ }
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d[TAG] !== true || d.dir !== 'to-ext' || typeof d.type !== 'string') return;
    if (!alive()) return;
    const p = d.payload;
    switch (d.type) {
      case 'hello':
        deckDetected = true;
        sendSettings();
        break;
      case 'set-settings':
        if (p && typeof p === 'object') persist(p);
        break;
      case 'detect-lang': {
        if (!p || typeof p.text !== 'string') return;
        chrome.i18n.detectLanguage(p.text, (res) => {
          let lang = '';
          const top = res && res.languages && res.languages[0];
          if (top && top.language !== 'und' && (res.isReliable || top.percentage >= 50)) lang = top.language;
          toPage('detect-lang-result', { id: p.id, lang });
        });
        break;
      }
      case 'status':
        lastStatus = p;
        safeSend({ p4u: true, type: 'status', status: p });
        break;
      case 'deck-plan':
        safeSend({ p4u: true, type: 'deck-plan', plan: p });
        break;
      case 'open-settings':
        safeSend({ p4u: true, type: 'open-settings' });
        break;
      case 'tts': {
        // Request → engine; the reply comes back as 'tts-reply' with the same reqId.
        if (!p || typeof p.op !== 'string') return;
        const reqId = p.reqId;
        try {
          chrome.runtime.sendMessage(Object.assign({}, p, { p4u: true, type: 'tts' }), (res) => {
            const err = chrome.runtime.lastError;
            toPage('tts-reply', { reqId, response: err ? { ok: false, error: err.message } : res });
          });
        } catch (e) {
          toPage('tts-reply', { reqId, response: { ok: false, error: String(e) } });
        }
        break;
      }
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes[KEY] && deckDetected && !pending) toPage('settings', changes[KEY].newValue || {});
    if (area === 'local' && changes.kokoroInstalled && deckDetected) toPage('kokoro-installed', changes.kokoroInstalled.newValue || {});
  });

  // Only inject the presenter (MAIN world) into pages that actually contain a reveal.js deck.
  const t0 = Date.now();
  (function detect(delay) {
    if (document.querySelector('.reveal .slides')) {
      safeSend({ p4u: true, type: 'inject' });
      return;
    }
    if (Date.now() - t0 > 30000) return;
    setTimeout(() => detect(Math.min(delay * 1.5, 3000)), delay);
  })(200);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.p4u !== true) return;
    if (msg.type === 'get-status') {
      sendResponse({ detected: deckDetected, status: lastStatus });
    } else if (msg.type === 'command' && typeof msg.name === 'string') {
      if (deckDetected) toPage('command', { name: msg.name, args: msg.args || null });
      sendResponse({ detected: deckDetected });
    } else if (msg.type === 'tts-event') {
      toPage('tts-event', msg);
    }
  });
})();
