/* Present4U – in-page floating control panel + caption bar (closed Shadow DOM). */
(function (root) {
  'use strict';

  const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif; }
  .panel {
    position: fixed; z-index: 2147483646; width: 320px;
    background: rgba(24, 26, 32, 0.94); color: #eef0f4; border-radius: 12px;
    box-shadow: 0 8px 28px rgba(0,0,0,.35); font-size: 12px; line-height: 1.3;
    border: 1px solid rgba(255,255,255,.08); user-select: none;
    backdrop-filter: blur(6px); overflow: hidden;
  }
  .panel.bottom-right { right: 16px; bottom: 16px; }
  .panel.bottom-left  { left: 16px;  bottom: 16px; }
  .panel.top-right    { right: 16px; top: 16px; }
  .panel.top-left     { left: 16px;  top: 16px; }
  .panel.min .body { display: none; }
  .panel.min { width: auto; }
  .head { display: flex; align-items: center; gap: 8px; padding: 8px 10px; cursor: move; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: #6b7280; flex: none; }
  .dot.on { background: #22c55e; } .dot.paused { background: #f59e0b; } .dot.blocked { background: #ef4444; }
  .title { font-weight: 600; letter-spacing: .2px; }
  .status { flex: 1; color: #aab1bd; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .panel.min .status { max-width: 160px; }
  .icon { background: none; border: 0; color: #cbd2dc; cursor: pointer; font-size: 14px; padding: 2px 4px; border-radius: 6px; }
  .icon:hover { background: rgba(255,255,255,.08); color: #fff; }
  .body { padding: 0 10px 10px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .row > * { min-width: 0; }
  .transport button {
    flex: 1; height: 32px; border-radius: 8px; border: 1px solid rgba(255,255,255,.1);
    background: rgba(255,255,255,.06); color: #fff; cursor: pointer; font-size: 15px;
  }
  .transport button:hover { background: rgba(255,255,255,.14); }
  .transport button.primary { background: #3b82f6; border-color: #3b82f6; flex: 1.4; }
  .transport button.primary:hover { background: #2563eb; }
  label.lbl { width: 46px; color: #aab1bd; flex: none; }
  input[type=range] { flex: 1 1 auto; width: 0; accent-color: #3b82f6; margin: 0; }
  .val { width: 40px; flex: none; text-align: right; font-variant-numeric: tabular-nums; color: #dfe3ea; }
  select {
    flex: 1 1 auto; width: 0; min-width: 0; text-overflow: ellipsis; background: #2a2e37; color: #eef0f4; border: 1px solid rgba(255,255,255,.12);
    border-radius: 6px; padding: 3px 4px; font-size: 12px;
  }
  .toggles { display: flex; gap: 6px; flex-wrap: wrap; }
  .chip {
    display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; border-radius: 999px;
    background: rgba(255,255,255,.06); border: 1px solid rgba(255,255,255,.1); cursor: pointer; color: #dfe3ea;
  }
  .chip input { margin: 0; accent-color: #3b82f6; }
  .transport button, .read { display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
  .read { width: 100%; height: 28px; border-radius: 8px; border: 1px solid rgba(255,255,255,.12);
          background: transparent; color: #dfe3ea; cursor: pointer; }
  .read:hover { background: rgba(255,255,255,.08); }
  .caption {
    position: fixed; z-index: 2147483645; left: 50%; bottom: 28px; transform: translateX(-50%);
    max-width: min(80vw, 980px); padding: 8px 16px; border-radius: 8px;
    background: rgba(0,0,0,.72); color: #fff; font-size: 20px; line-height: 1.4; text-align: center;
    pointer-events: none; opacity: 0; transition: opacity .2s;
  }
  .caption.show { opacity: 1; }
  .toast {
    position: fixed; z-index: 2147483647; left: 50%; top: 24px; transform: translateX(-50%);
    background: #ef4444; color: #fff; padding: 10px 16px; border-radius: 10px; font-size: 14px;
    box-shadow: 0 6px 20px rgba(0,0,0,.3); cursor: pointer; display: none;
  }
  .toast.show { display: block; }
  .row.disabled { opacity: .4; }
  .notice { background: rgba(59,130,246,.18); border: 1px solid rgba(59,130,246,.45); color: #dbe7ff;
            border-radius: 8px; padding: 6px 8px; font-size: 11.5px; line-height: 1.35; cursor: pointer; }
  .notice.warn { background: rgba(245,158,11,.16); border-color: rgba(245,158,11,.5); color: #fde7c2; }
  .notice[hidden], .prep[hidden] { display: none; }
  .prep { display: flex; align-items: center; gap: 6px; color: #aab1bd; font-size: 11.5px; }
  .spin { width: 10px; height: 10px; border: 2px solid rgba(255,255,255,.25); border-top-color: #3b82f6;
          border-radius: 50%; animation: spin .8s linear infinite; flex: none; }
  @keyframes spin { to { transform: rotate(360deg); } }
  `;

  const svg = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">${d}</svg>`;
  const ICON = {
    prev: svg('<path d="M6 5h2v14H6zM20 5v14L9 12z"/>'),
    next: svg('<path d="M16 5h2v14h-2zM4 5v14l11-7z"/>'),
    play: svg('<path d="M7 4v16l13-8z"/>'),
    pause: svg('<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>'),
    stop: svg('<path d="M6 6h12v12H6z"/>'),
    speak: svg('<path d="M3 9v6h4l5 4V5L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/>')
  };

  const HTML = `
  <div class="panel bottom-left" part="panel">
    <div class="head">
      <span class="dot"></span><span class="title">Present4U</span>
      <span class="status">Off</span>
      <button class="icon" data-act="settings" title="All settings">⚙</button>
      <button class="icon" data-act="min" title="Minimize">–</button>
    </div>
    <div class="body">
      <div class="notice" hidden></div>
      <div class="prep" hidden><span class="spin"></span><span>Preparing Kokoro audio…</span></div>
      <div class="row transport">
        <button data-act="prev" title="Previous slide">${ICON.prev}</button>
        <button data-act="play" class="primary" title="Start / pause narration">${ICON.play}</button>
        <button data-act="stop" title="Stop narration">${ICON.stop}</button>
        <button data-act="next" title="Next slide">${ICON.next}</button>
      </div>
      <button class="read" data-act="read" title="Read this slide's notes now">${ICON.speak}<span>Read this slide</span></button>
      <div class="row"><label class="lbl">Speed</label><input type="range" data-set="rate" min="0.5" max="2" step="0.05"><span class="val" data-val="rate"></span></div>
      <div class="row" data-row="pitch"><label class="lbl">Pitch</label><input type="range" data-set="pitch" min="0" max="2" step="0.05"><span class="val" data-val="pitch"></span></div>
      <div class="row"><label class="lbl">Tone</label>
        <select data-set="tonePreset">
          <option value="calm">Calm</option><option value="neutral">Neutral</option>
          <option value="energetic">Energetic</option><option value="deep">Deep</option>
          <option value="custom">Custom</option>
        </select>
      </div>
      <div class="row"><label class="lbl">Pause</label><input type="range" data-set="pauseBetweenSlides" min="0" max="10" step="0.5"><span class="val" data-val="pauseBetweenSlides"></span></div>
      <div class="row"><label class="lbl">Engine</label>
        <select data-set="engine"><option value="browser">Chrome voices</option><option value="kokoro">Kokoro (local, natural)</option></select>
      </div>
      <div class="row"><label class="lbl">Lang</label><select data-set="language"></select></div>
      <div class="row"><label class="lbl">Voice</label><select data-voice></select></div>
      <div class="toggles">
        <label class="chip"><input type="checkbox" data-set="autoAdvance"> Auto-advance</label>
        <label class="chip"><input type="checkbox" data-set="showCaptions"> Captions</label>
        <label class="chip"><input type="checkbox" data-set="loop"> Loop</label>
      </div>
    </div>
  </div>
  <div class="caption"></div>
  <div class="toast">Click here to start narration (Chrome needs one click on the page first)</div>
  `;

  const STATE_LABEL = {
    off: 'Off', reading: 'Reading', dwell: 'Showing', fragment: 'Revealing', waiting: 'Next slide…',
    idle: 'Listening', paused: 'Paused', blocked: 'Click to allow audio'
  };

  function Panel(opts) {
    const { presenter, speaker, getSettings, setSettings, openSettings, langMod } = opts;
    const getInstalled = opts.getInstalled || (() => ({}));
    const router = opts.router || null;
    const host = document.createElement('div');
    host.id = 'present4u-root';
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `<style>${CSS}</style>${HTML}`;
    // Keep reveal.js from seeing keys typed into our controls.
    // Keys typed into our sliders/selects must not drive reveal.js; everything else passes through.
    ['keydown', 'keyup', 'keypress'].forEach((t) => host.addEventListener(t, (e) => {
      const target = e.composedPath()[0];
      if (target && target.matches && target.matches('input[type=range], select')) e.stopPropagation();
    }));
    // Hand focus back to the deck after using a control, so arrow keys / space keep navigating.
    const releaseFocus = (el) => setTimeout(() => { if (el && el.blur) el.blur(); }, 0);
    document.body.appendChild(host);

    const $ = (sel) => shadow.querySelector(sel);
    const panel = $('.panel');
    const statusEl = $('.status');
    const dot = $('.dot');
    const playBtn = $('[data-act=play]');
    const caption = $('.caption');
    const toast = $('.toast');
    const langSel = $('[data-set=language]');
    const voiceSel = $('[data-voice]');
    const notice = $('.notice');
    const prep = $('.prep');
    const engineSel = $('[data-set=engine]');
    let lastStatus = presenter.status();
    let lastRoute = null;
    let captionTimer = null;
    let noticeTimer = null;
    let noticeAction = null;

    /* ---- actions ---- */
    shadow.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      releaseFocus(btn);
      switch (btn.dataset.act) {
        case 'play': presenter.togglePause(); break;
        case 'stop': presenter.stop(); break;
        case 'prev': presenter.prev(); break;
        case 'next': presenter.next(); break;
        case 'read': presenter.readCurrent(); break;
        case 'min': panel.classList.toggle('min'); btn.textContent = panel.classList.contains('min') ? '+' : '–'; break;
        case 'settings': openSettings && openSettings(); break;
      }
    });
    toast.addEventListener('click', () => { hideToast(); presenter.retryBlocked(); });
    notice.addEventListener('click', () => { const a = noticeAction; hideNotice(); if (a) a(); });

    shadow.addEventListener('input', (e) => {
      const el = e.target;
      if (el.matches('input[type=range][data-set]')) {
        const key = el.dataset.set;
        updateVal(key, parseFloat(el.value));
        setSettings({ [key]: parseFloat(el.value) });
      }
    });
    shadow.addEventListener('change', (e) => {
      const el = e.target;
      releaseFocus(el);
      if (el.matches('input[type=checkbox][data-set]')) setSettings({ [el.dataset.set]: el.checked });
      else if (el.matches('select[data-set=tonePreset]')) setSettings({ tonePreset: el.value });
      else if (el.matches('select[data-set=language]')) setSettings({ language: el.value });
      else if (el.matches('select[data-set=engine]')) setSettings({ engine: el.value });
      else if (el.matches('select[data-voice]')) {
        const r = currentRoute();
        if (r && r.engine === 'kokoro') setSettings({ kokoroVoices: { [r.lang]: el.value } });
        else {
          const lang = currentLang();
          if (lang) setSettings({ voicePrefs: { [lang]: el.value || null } });
        }
      }
    });

    /* ---- dragging ---- */
    (function drag() {
      const head = $('.head');
      let sx, sy, ox, oy, dragging = false;
      head.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        dragging = true;
        const r = panel.getBoundingClientRect();
        sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
        head.setPointerCapture(e.pointerId);
      });
      head.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const x = Math.min(window.innerWidth - 60, Math.max(0, ox + e.clientX - sx));
        const y = Math.min(window.innerHeight - 30, Math.max(0, oy + e.clientY - sy));
        panel.style.left = x + 'px'; panel.style.top = y + 'px';
        panel.style.right = 'auto'; panel.style.bottom = 'auto';
      });
      head.addEventListener('pointerup', () => { dragging = false; });
    })();

    /* ---- rendering ---- */
    function updateVal(key, v) {
      const el = $(`[data-val=${key}]`);
      if (!el) return;
      el.textContent = key === 'rate' ? v.toFixed(2) + '×' : key === 'pauseBetweenSlides' ? v.toFixed(1) + 's' : v.toFixed(2);
    }

    function currentLang() {
      const st = getSettings();
      if (st.language !== 'auto') return st.language;
      return lastStatus.lang || document.documentElement.lang || navigator.language || '';
    }

    function renderLanguages() {
      const st = getSettings();
      const voices = speaker.getVoices();
      const langs = Array.from(new Set(voices.map((v) => langMod.normalizeLang(v.lang)).filter(Boolean))).sort();
      if (st.language !== 'auto' && !langs.includes(st.language)) langs.unshift(st.language);
      const frag = document.createDocumentFragment();
      const auto = new Option('Auto-detect', 'auto');
      frag.appendChild(auto);
      for (const l of langs) frag.appendChild(new Option(`${langMod.langLabel(l, navigator.language)} (${l})`, l));
      langSel.replaceChildren(frag);
      langSel.value = st.language;
    }

    function currentRoute() {
      return router ? router.route(currentLang()) : null;
    }

    function renderEngine() {
      const st = getSettings();
      const inst = getInstalled() || {};
      engineSel.value = st.engine;
      const r = currentRoute();
      const kokoroHere = !!(r && r.engine === 'kokoro');
      const pitchRow = $('[data-row=pitch]');
      pitchRow.classList.toggle('disabled', kokoroHere);
      pitchRow.querySelector('input').disabled = kokoroHere;
      pitchRow.title = kokoroHere ? 'Kokoro voices have a fixed pitch; pick a different voice instead.' : '';
      if (st.engine === 'kokoro' && !(inst.core && inst.core.length)) {
        showNotice('Kokoro isn\u2019t installed yet. Click here to download the model and the languages you need.', { sticky: true, action: openSettings, kind: 'info' });
      } else if (noticeAction === openSettings) {
        hideNotice();
      }
    }

    function renderVoices() {
      const st = getSettings();
      const lang = currentLang();
      const r = currentRoute();
      if (r && r.engine === 'kokoro') {
        const ids = ((getInstalled() || {}).langs || {})[r.lang] || [];
        const frag = document.createDocumentFragment();
        for (const id of ids) {
          const [prefix, raw] = id.split('_');
          const o = new Option(`${raw.charAt(0).toUpperCase() + raw.slice(1)} (${prefix[1] === 'f' ? 'female' : 'male'}, Kokoro)`, id);
          frag.appendChild(o);
        }
        voiceSel.replaceChildren(frag);
        voiceSel.value = r.voice;
        voiceSel.title = 'Kokoro voice for ' + r.lang;
        return;
      }
      const base = langMod.baseLang(lang);
      const voices = speaker.getVoices().filter((v) => langMod.baseLang(v.lang) === base);
      const chosen = langMod.pickVoice(speaker.getVoices(), lang, st.voicePrefs);
      const frag = document.createDocumentFragment();
      frag.appendChild(new Option(voices.length ? 'Automatic' : `No voice for ${lang || '—'}`, ''));
      for (const v of voices) {
        const o = new Option(v.name, v.voiceURI);
        o.title = `${v.name} (${v.lang})`;
        frag.appendChild(o);
      }
      voiceSel.replaceChildren(frag);
      const pref = st.voicePrefs[langMod.normalizeLang(lang)] || st.voicePrefs[base];
      voiceSel.value = pref && voices.some((v) => v.voiceURI === pref) ? pref : '';
      voiceSel.title = chosen ? `Using: ${chosen.name}` : '';
    }

    function renderSettings() {
      const st = getSettings();
      panel.className = 'panel ' + st.panelPosition + (panel.classList.contains('min') ? ' min' : '');
      if (panel.style.left) panel.classList.remove(st.panelPosition); // user dragged it
      host.style.display = st.showPanel ? '' : 'none';
      for (const el of shadow.querySelectorAll('input[type=range][data-set]')) {
        if (shadow.activeElement !== el) el.value = st[el.dataset.set];
        updateVal(el.dataset.set, Number(st[el.dataset.set]));
      }
      for (const el of shadow.querySelectorAll('input[type=checkbox][data-set]')) el.checked = !!st[el.dataset.set];
      $('[data-set=tonePreset]').value = st.tonePreset;
      renderLanguages();
      renderVoices();
      renderEngine();
      if (!st.showCaptions) caption.classList.remove('show');
    }

    function renderRoute(r) {
      lastRoute = r;
      renderEngine();
      renderVoices();
      renderStatus(lastStatus);
    }

    function showNotice(text, { sticky = false, action = null, kind = 'warn' } = {}) {
      notice.textContent = text;
      notice.className = 'notice' + (kind === 'warn' ? ' warn' : '');
      notice.hidden = false;
      noticeAction = action;
      clearTimeout(noticeTimer);
      if (!sticky) noticeTimer = setTimeout(hideNotice, 9000);
    }
    function hideNotice() { notice.hidden = true; noticeAction = null; }
    function showPreparing(on) { prep.hidden = !on; }

    function renderStatus(status) {
      const prevLang = lastStatus.lang;
      lastStatus = status;
      const parts = [];
      if (status.total) parts.push(`${status.slideNumber}/${status.total}`);
      parts.push(STATE_LABEL[status.state] || status.state);
      if (status.lang && status.state !== 'off') parts.push(langMod.langLabel(status.lang, status.lang));
      if (lastRoute && status.state !== 'off') parts.push(lastRoute.engine === 'kokoro' ? 'Kokoro' : 'Chrome');
      statusEl.textContent = parts.join(' · ');
      dot.className = 'dot' + (status.state === 'blocked' ? ' blocked' : status.state === 'paused' ? ' paused' : status.on || status.state === 'reading' ? ' on' : '');
      const active = status.state === 'reading' || status.state === 'waiting' || status.state === 'dwell' || status.state === 'fragment';
      playBtn.innerHTML = active ? ICON.pause : ICON.play;
      playBtn.title = active ? 'Pause' : status.state === 'paused' ? 'Resume' : 'Start narration';
      if (status.state !== 'reading' && status.state !== 'paused') { caption.classList.remove('show'); showPreparing(false); }
      if (status.state !== 'blocked') hideToast();
      if (status.lang !== prevLang) { renderVoices(); renderEngine(); }
    }

    function showCaption(c) {
      if (!getSettings().showCaptions || c.type !== 'speech') return;
      caption.textContent = c.text;
      caption.lang = c.lang || '';
      caption.classList.add('show');
      clearTimeout(captionTimer);
      captionTimer = setTimeout(() => caption.classList.remove('show'), 20000);
    }

    function showToast() { toast.classList.add('show'); }
    function hideToast() { toast.classList.remove('show'); }

    speaker.on('voices', () => { renderLanguages(); renderVoices(); });
    renderSettings();
    renderStatus(lastStatus);

    return {
      renderSettings,
      renderStatus,
      renderRoute,
      showNotice,
      showPreparing,
      showCaption,
      showToast,
      hideToast,
      destroy() { host.remove(); }
    };
  }

  root.__present4u = root.__present4u || {};
  root.__present4u.Panel = Panel;
})(typeof globalThis !== 'undefined' ? globalThis : this);
