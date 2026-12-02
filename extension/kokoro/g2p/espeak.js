// espeak-ng based G2P for Spanish, French, Italian, Brazilian Portuguese and Hindi.
// Port of misaki's EspeakG2P (Kokoro v1.0 settings) on top of phonemizer's punctuation handling:
// punctuation runs are kept verbatim, the text between them is phonemized with stress marks and
// '^' ties, then misaki's e2m substitutions are applied.
//
// runEspeak(voice, lines) must return one phoneme string per input line (see engine.worker.js).

// phonemizer's default punctuation marks
const MARKS_RE = /(\s*[;:,.!?¡¿—…"«»“”(){}[\]]+\s*)+/g;

// misaki EspeakG2P.e2m, applied in sorted-key order like the Python implementation.
const E2M = Object.entries({
  'a^ɪ': 'I', 'a^ʊ': 'W',
  'd^z': 'ʣ', 'd^ʒ': 'ʤ',
  'e^ɪ': 'A',
  'o^ʊ': 'O', 'ə^ʊ': 'Q',
  's^s': 'S',
  't^s': 'ʦ', 't^ʃ': 'ʧ',
  'ɔ^ɪ': 'Y'
}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

export const ESPEAK_VOICES = { es: 'es', fr: 'fr-fr', it: 'it', 'pt-br': 'pt-br', hi: 'hi' };

/** Split text into alternating text / punctuation parts (phonemizer.Punctuation.preserve). */
export function splitPunctuation(text) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(MARKS_RE)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index) });
    parts.push({ mark: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

export function postProcess(ps) {
  for (const [a, b] of E2M) ps = ps.split(a).join(b);
  return ps.replace(/\^/g, '').replace(/-/g, '');
}

export function createEspeakG2P({ runEspeak }) {
  return async function espeakG2P(text, lang) {
    const voice = ESPEAK_VOICES[lang];
    if (!voice) throw new Error(`espeak G2P: unsupported language ${lang}`);
    text = text.replace(/«/g, '“').replace(/»/g, '”').replace(/\(/g, '«').replace(/\)/g, '»');
    const parts = splitPunctuation(text);
    const pieces = parts.filter((p) => p.text !== undefined && p.text.trim());
    const phon = pieces.length ? await runEspeak(voice, pieces.map((p) => p.text.trim())) : [];
    pieces.forEach((p, i) => { p.ph = (phon[i] || '').replace(/\([a-z-]+\)/g, '').replace(/\s+/g, ' ').trim(); });
    let out = '';
    for (const p of parts) {
      if (p.mark !== undefined) out += p.mark;
      else if (p.ph !== undefined) out += p.ph;
      else out += p.text;
    }
    out = postProcess(out.trim());
    return out.replace(/«/g, '(').replace(/»/g, ')');
  };
}
