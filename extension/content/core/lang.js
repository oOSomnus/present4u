/* Present4U – language resolution and voice matching. Pure. */
(function (root) {
  'use strict';

  function normalizeLang(tag) {
    if (!tag || typeof tag !== 'string') return '';
    const parts = tag.trim().replace(/_/g, '-').split('-').filter(Boolean);
    if (!parts.length) return '';
    return parts.map((p, i) => {
      if (i === 0) return p.toLowerCase();
      if (p.length === 2) return p.toUpperCase();          // region
      if (p.length === 4) return p[0].toUpperCase() + p.slice(1).toLowerCase(); // script
      return p;
    }).join('-');
  }

  function baseLang(tag) {
    return normalizeLang(tag).split('-')[0];
  }

  /**
   * Decide which language to speak a slide in.
   * Order: explicit per-slide attribute → fixed setting → (auto) detected → document lang → fallback.
   * When the detected language shares a base with the document language, the more specific tag wins.
   */
  function resolveLanguage(opts) {
    const o = opts || {};
    const explicit = normalizeLang(o.explicit);
    if (explicit) return explicit;
    const setting = o.setting && o.setting !== 'auto' ? normalizeLang(o.setting) : '';
    if (setting) return setting;
    const detected = o.detected && o.detected !== 'und' ? normalizeLang(o.detected) : '';
    const docLang = normalizeLang(o.docLang);
    if (detected) {
      if (docLang && baseLang(docLang) === baseLang(detected) && docLang.length > detected.length) return docLang;
      return detected;
    }
    return docLang || normalizeLang(o.fallback) || 'en-US';
  }

  function rankVoice(v) {
    // Lower is better: default voice, then Google (higher quality in Chrome), then others.
    if (v.default) return 0;
    if (/google/i.test(v.name || '')) return 1;
    return 2;
  }

  /**
   * Pick a SpeechSynthesisVoice-like object for `lang`.
   * voices: [{ voiceURI, name, lang, default, localService }]
   * prefs:  { [lang or base]: voiceURI }
   */
  function pickVoice(voices, lang, prefs) {
    if (!Array.isArray(voices) || !voices.length) return null;
    const target = normalizeLang(lang);
    const base = baseLang(target);
    prefs = prefs || {};

    const prefURI = prefs[target] || prefs[base];
    if (prefURI) {
      const v = voices.find((x) => x.voiceURI === prefURI);
      if (v) return v;
    }
    const sorted = (list) => list.slice().sort((a, b) => rankVoice(a) - rankVoice(b));
    const exact = voices.filter((v) => normalizeLang(v.lang) === target);
    if (exact.length) return sorted(exact)[0];
    const sameBase = voices.filter((v) => baseLang(v.lang) === base);
    if (sameBase.length) return sorted(sameBase)[0];
    return null;
  }

  /** Human-readable language name, e.g. 'zh-CN' → '中文（中国）' when displayLocale is the same language. */
  function langLabel(tag, displayLocale) {
    const t = normalizeLang(tag);
    if (!t) return '';
    try {
      const dn = new Intl.DisplayNames([displayLocale || t], { type: 'language' });
      return dn.of(t) || t;
    } catch (_) {
      return t;
    }
  }

  /**
   * Kokoro-82M language pack for a BCP-47 tag, or null when Kokoro can't speak it.
   * en-GB → en-gb, other English → en-us, es/fr/it/hi/ja/zh by base, any Portuguese → pt-br.
   */
  function kokoroLangFor(tag) {
    const t = normalizeLang(tag);
    const base = baseLang(t);
    if (base === 'en') return /^en-GB\b/.test(t) ? 'en-gb' : 'en-us';
    if (base === 'pt') return 'pt-br';
    if (base === 'zh' || base === 'cmn') return 'zh';
    if (['es', 'fr', 'it', 'hi', 'ja'].includes(base)) return base;
    return null;
  }

  const api = { normalizeLang, baseLang, resolveLanguage, pickVoice, langLabel, kokoroLangFor };
  root.__present4u = root.__present4u || {};
  root.__present4u.lang = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
