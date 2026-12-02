/* Present4U – settings: defaults, tone presets, validation. */
(function (root) {
  'use strict';

  const DEFAULTS = Object.freeze({
    language: 'auto',          // 'auto' or a BCP-47 tag such as 'en-US'
    voicePrefs: {},            // { 'en': voiceURI, 'zh-CN': voiceURI, ... }
    rate: 1.0,
    pitch: 1.0,
    volume: 1.0,
    tonePreset: 'neutral',
    autoAdvance: true,
    pauseBetweenSlides: 1.5,   // seconds
    emptySlideDwell: 3,        // seconds on slides without notes
    fragments: 'after',        // 'after' | 'before'
    fragmentDelay: 0.8,        // seconds between fragment steps
    loop: false,
    showPanel: true,
    showCaptions: true,
    panelPosition: 'bottom-left',
    engine: 'browser',         // 'browser' (Chrome voices) | 'kokoro' (local Kokoro-82M)
    kokoroVoices: {},          // { 'en-us': 'af_heart', zh: 'zf_xiaobei', ... }
    kokoroQuality: 'q8',       // 'q8' | 'fp32' – which installed model to use
    kokoroDevice: 'auto',      // 'auto' | 'webgpu' | 'wasm'
    kokoroThreads: 0,          // CPU threads for Kokoro; 0 = automatic
    cacheMaxMB: 500,
    prefetchNext: true
  });

  const TONE_PRESETS = Object.freeze({
    calm:      { rate: 0.85, pitch: 0.9 },
    neutral:   { rate: 1.0,  pitch: 1.0 },
    energetic: { rate: 1.15, pitch: 1.25 },
    deep:      { rate: 0.95, pitch: 0.6 }
  });

  const RANGES = {
    rate: [0.5, 2],
    pitch: [0, 2],
    volume: [0, 1],
    pauseBetweenSlides: [0, 30],
    emptySlideDwell: [0, 60],
    fragmentDelay: [0, 10],
    cacheMaxMB: [50, 20000],
    kokoroThreads: [0, 64]
  };

  const INTEGERS = ['kokoroThreads'];

  const ENUMS = {
    fragments: ['after', 'before'],
    panelPosition: ['bottom-right', 'bottom-left', 'top-right', 'top-left'],
    tonePreset: ['calm', 'neutral', 'energetic', 'deep', 'custom'],
    engine: ['browser', 'kokoro'],
    kokoroQuality: ['q8', 'fp32'],
    kokoroDevice: ['auto', 'webgpu', 'wasm']
  };

  const BOOLS = ['autoAdvance', 'loop', 'showPanel', 'showCaptions', 'prefetchNext'];

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  /** Merge a partial settings object onto a base (defaults by default), validating each field. */
  function mergeSettings(partial, base) {
    const out = Object.assign({}, base || DEFAULTS);
    out.voicePrefs = Object.assign({}, out.voicePrefs || {});
    out.kokoroVoices = Object.assign({}, out.kokoroVoices || {});
    if (!partial || typeof partial !== 'object') return out;

    for (const key of Object.keys(RANGES)) {
      if (key in partial) {
        const n = Number(partial[key]);
        if (Number.isFinite(n)) out[key] = clamp(INTEGERS.includes(key) ? Math.round(n) : n, RANGES[key][0], RANGES[key][1]);
      }
    }
    for (const key of Object.keys(ENUMS)) {
      if (key in partial && ENUMS[key].includes(partial[key])) out[key] = partial[key];
    }
    for (const key of BOOLS) {
      if (key in partial) out[key] = Boolean(partial[key]);
    }
    if (typeof partial.language === 'string' && /^(auto|[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*)$/.test(partial.language)) {
      out.language = partial.language;
    }
    if (partial.voicePrefs && typeof partial.voicePrefs === 'object') {
      for (const [k, v] of Object.entries(partial.voicePrefs)) {
        if (typeof v === 'string' && v) out.voicePrefs[k] = v;
        else if (v == null || v === '') delete out.voicePrefs[k];
      }
    }
    if (partial.kokoroVoices && typeof partial.kokoroVoices === 'object') {
      for (const [k, v] of Object.entries(partial.kokoroVoices)) {
        if (typeof v === 'string' && /^[a-z]{2}_[a-z]+$/.test(v)) out.kokoroVoices[k] = v;
        else if (v == null || v === '') delete out.kokoroVoices[k];
      }
    }
    return out;
  }

  /** Return the rate/pitch patch for a preset name, or null. */
  function applyTonePreset(name) {
    const p = TONE_PRESETS[name];
    return p ? { tonePreset: name, rate: p.rate, pitch: p.pitch } : null;
  }

  /** Which preset (if any) matches the given rate/pitch exactly. */
  function detectPreset(rate, pitch) {
    for (const [name, p] of Object.entries(TONE_PRESETS)) {
      if (Math.abs(p.rate - rate) < 1e-6 && Math.abs(p.pitch - pitch) < 1e-6) return name;
    }
    return 'custom';
  }

  const api = { DEFAULTS, TONE_PRESETS, RANGES, mergeSettings, applyTonePreset, detectPreset, clamp };
  root.__present4u = root.__present4u || {};
  root.__present4u.settings = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
