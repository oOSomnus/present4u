/* Present4U – text utilities: notes HTML → speakable segments. Pure, DOM-free. */
(function (root) {
  'use strict';

  const NAMED_ENTITIES = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—',
    hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®',
    trade: '™', middot: '·', bull: '•', laquo: '«', raquo: '»', times: '×', divide: '÷',
    euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°', shy: ''
  };

  function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, body) => {
      if (body[0] === '#') {
        const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        try { return String.fromCodePoint(code); } catch (_) { return m; }
      }
      const v = NAMED_ENTITIES[body.toLowerCase()];
      return v !== undefined ? v : m;
    });
  }

  /**
   * Convert speaker-notes HTML (or plain text) into plain text.
   * Block-level boundaries become newlines so each line is spoken as its own phrase.
   */
  function notesHtmlToText(html) {
    if (html == null) return '';
    let s = String(html);
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    s = s.replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, '');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/?(p|div|li|ul|ol|h[1-6]|blockquote|pre|tr|table|section|aside|dt|dd|hr)\b[^>]*>/gi, '\n');
    s = s.replace(/<[^>]+>/g, '');
    s = decodeEntities(s);
    s = s.replace(/[ \t\f\v ]+/g, ' ');
    s = s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    return s;
  }

  // [pause], [pause 2], [pause 2s], [pause 1.5 s], [pause 500ms], [pause: 2]
  const PAUSE_RE = /\[\s*pause\s*:?\s*(?:(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?)?)?\s*\]/gi;
  const DEFAULT_PAUSE_MS = 1000;
  const MAX_CHUNK = 180;
  // The first chunk of a slide is kept short: neural voices can't start speaking until a whole
  // chunk is synthesized, while later chunks are generated as earlier ones play.
  const FIRST_CHUNK = { max: 80, minHead: 20, minWordHead: 40, minRest: 20 };
  const FIRST_CHUNK_CJK = { max: 32, minHead: 8, minRest: 8 };
  // en / es / fr / it / pt words a phrase often starts with.
  const BREAK_BEFORE = /\s(?=(?:and|but|or|because|which|that|when|while|where|so|then|to|with|for|from|into|about|after|before|y|o|pero|porque|que|cuando|para|et|ou|mais|parce|qui|quand|pour|avec|e|ma|perché|che|quando|per|con|mas|quando|com)\s)/giu;
  const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u;

  function pauseToMs(num, unit) {
    if (num == null) return DEFAULT_PAUSE_MS;
    const n = parseFloat(num);
    if (!Number.isFinite(n)) return DEFAULT_PAUSE_MS;
    return Math.round(unit && unit.toLowerCase() === 'ms' ? n : n * 1000);
  }

  function segmentSentences(text, lang) {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      try {
        const seg = new Intl.Segmenter(lang || undefined, { granularity: 'sentence' });
        return Array.from(seg.segment(text), (x) => x.segment.trim()).filter(Boolean);
      } catch (_) { /* fall through */ }
    }
    return text.split(/(?<=[.!?。！？])\s*/u).map((x) => x.trim()).filter(Boolean);
  }

  /** Split an over-long sentence at clause punctuation, then at whitespace, then hard-cut. */
  function splitLong(sentence, max) {
    max = max || MAX_CHUNK;
    if (sentence.length <= max) return [sentence];
    const out = [];
    const clauses = sentence.split(/(?<=[,;:，、；：])\s*/u).filter(Boolean);
    let buf = '';
    const flush = () => { if (buf.trim()) out.push(buf.trim()); buf = ''; };
    for (const c of clauses) {
      if ((buf + ' ' + c).trim().length <= max) {
        buf = buf ? buf + (/[　-鿿＀-￯]$/u.test(buf) ? '' : ' ') + c : c;
        continue;
      }
      flush();
      if (c.length <= max) { buf = c; continue; }
      // clause itself too long: split on whitespace, or hard-cut (CJK without spaces)
      const words = c.split(/\s+/);
      if (words.length > 1) {
        for (const w of words) {
          if ((buf + ' ' + w).trim().length > max) flush();
          buf = buf ? buf + ' ' + w : w;
        }
      } else {
        for (let i = 0; i < c.length; i += max) out.push(c.slice(i, i + max));
      }
    }
    flush();
    return out;
  }

  /**
   * Split a short head off a long sentence: at the last clause punctuation that leaves a head of
   * a reasonable size, else (space-separated scripts only) at the last word boundary. Returns
   * [sentence] when no natural cut exists.
   */
  function splitHead(sentence) {
    const cjk = CJK_RE.test(sentence);
    const lim = cjk ? FIRST_CHUNK_CJK : FIRST_CHUNK;
    if (sentence.length <= lim.max) return [sentence];
    const window = sentence.slice(0, lim.max + 1);
    const cut = (at) => {
      const head = sentence.slice(0, at).trim();
      const rest = sentence.slice(at).trim();
      return head.length >= lim.minHead && rest.length >= lim.minRest ? [head, rest] : null;
    };
    const clause = /[,;:，、；：](?=\s|$|[^\d])/gu;
    let at = -1, m;
    while ((m = clause.exec(window)) !== null) if (m.index + 1 <= lim.max) at = m.index + 1;
    if (at >= lim.minHead) { const r = cut(at); if (r) return r; }
    if (!cjk) {
      // Prefer cutting before a conjunction/preposition ("… works | and why …"); that's where a
      // speaker would breathe. Otherwise the last space.
      let best = -1;
      BREAK_BEFORE.lastIndex = 0;
      while ((m = BREAK_BEFORE.exec(window)) !== null) if (m.index >= lim.minWordHead && m.index < lim.max) best = m.index;
      if (best < 0) best = window.lastIndexOf(' ');
      if (best >= lim.minWordHead) { const r = cut(best); if (r) return r; }
    }
    return [sentence];
  }

  /**
   * Turn plain notes text into an ordered list of segments:
   *   { type: 'speech', text } | { type: 'pause', ms }
   */
  function buildSegments(text, lang, maxChunk) {
    const segments = [];
    if (!text) return segments;
    let last = 0;
    let first = true;
    const pushSpeech = (part) => {
      for (const line of part.split('\n')) {
        const l = line.trim();
        if (!l) continue;
        for (const sentence of segmentSentences(l, lang)) {
          if (!/[\p{L}\p{N}]/u.test(sentence)) continue;
          const pieces = first ? splitHead(sentence) : [sentence];
          first = false;
          for (const piece of pieces) {
            for (const chunk of splitLong(piece, maxChunk)) {
              if (/[\p{L}\p{N}]/u.test(chunk)) segments.push({ type: 'speech', text: chunk });
            }
          }
        }
      }
    };
    PAUSE_RE.lastIndex = 0;
    let m;
    while ((m = PAUSE_RE.exec(text)) !== null) {
      pushSpeech(text.slice(last, m.index));
      segments.push({ type: 'pause', ms: pauseToMs(m[1], m[2]) });
      last = m.index + m[0].length;
    }
    pushSpeech(text.slice(last));
    return segments;
  }

  /** Notes text with pause directives removed (for language detection / display). */
  function stripDirectives(text) {
    return String(text || '').replace(PAUSE_RE, ' ').replace(/[ \t]+/g, ' ').trim();
  }

  const api = { decodeEntities, notesHtmlToText, segmentSentences, splitLong, splitHead, buildSegments, stripDirectives, DEFAULT_PAUSE_MS, MAX_CHUNK, FIRST_CHUNK };
  root.__present4u = root.__present4u || {};
  root.__present4u.text = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
