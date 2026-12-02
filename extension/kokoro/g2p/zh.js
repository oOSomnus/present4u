// Mandarin G2P for Kokoro-82M v1.0.
// Port of misaki's legacy ZHG2P (jieba + pypinyin + pinyin_to_ipa + retone), which is what the
// v1.0 Chinese voices were trained on. Word segmentation uses Intl.Segmenter (ICU dictionary)
// instead of jieba; pinyin comes from pinyin-pro (injected) with tone sandhi disabled, matching
// pypinyin's lazy_pinyin output.
import { an2cn } from './zh-numbers.js';

const INITIAL = {
  b: 'p', c: 'ʦʰ', ch: 'ꭧʰ', d: 't', f: 'f', g: 'k', h: 'x', j: 'ʨ', k: 'kʰ', l: 'l', m: 'm', n: 'n',
  p: 'pʰ', q: 'ʨʰ', r: 'ɻ', s: 's', sh: 'ʂ', t: 'tʰ', x: 'ɕ', z: 'ʦ', zh: 'ꭧ'
};
const SYLLABIC = { hm: ['h', 'm0'], hng: ['h', 'ŋ0'], m: ['m0'], n: ['n0'], ng: ['ŋ0'] };
const INTERJECTION = { io: ['j', 'ɔ0'], 'ê': ['ɛ0'], er: ['ɚ0'], o: ['ɔ0'] };
const FINAL = {
  a: ['a0'], ai: ['ai̯0'], an: ['a0', 'n'], ang: ['a0', 'ŋ'], ao: ['au̯0'], e: ['ɤ0'], ei: ['ei̯0'],
  en: ['ə0', 'n'], eng: ['ə0', 'ŋ'], i: ['i0'], ia: ['j', 'a0'], ian: ['j', 'ɛ0', 'n'],
  iang: ['j', 'a0', 'ŋ'], iao: ['j', 'au̯0'], ie: ['j', 'e0'], in: ['i0', 'n'], iou: ['j', 'ou̯0'],
  ing: ['i0', 'ŋ'], iong: ['j', 'ʊ0', 'ŋ'], ong: ['ʊ0', 'ŋ'], ou: ['ou̯0'], u: ['u0'],
  uei: ['w', 'ei̯0'], ua: ['w', 'a0'], uai: ['w', 'ai̯0'], uan: ['w', 'a0', 'n'], uen: ['w', 'ə0', 'n'],
  uang: ['w', 'a0', 'ŋ'], ueng: ['w', 'ə0', 'ŋ'], uo: ['w', 'o0'], o: ['w', 'o0'],
  'ü': ['y0'], 'üe': ['ɥ', 'e0'], 'üan': ['ɥ', 'ɛ0', 'n'], 'ün': ['y0', 'n']
};
const AFTER_ZH_CH_SH_R = { i: ['ɻ̩0'] };
const AFTER_Z_C_S = { i: ['ɹ̩0'] };
// misaki's retone(): Chao tone letters → arrows.
const TONE = { 1: '→', 2: '↗', 3: '↓', 4: '↘', 5: '' };
const INITIALS = ['zh', 'ch', 'sh', 'b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's'];

/** pypinyin to_finals(strict=True, v_to_u=True) for a toneless, lowercase syllable. */
function strictFinal(initial, py) {
  let rest = initial ? py.slice(initial.length) : py;
  rest = rest.replace(/v/g, 'ü');
  if (!initial) {
    if (rest.startsWith('yu')) return 'ü' + rest.slice(2);
    if (rest.startsWith('yi')) return 'i' + rest.slice(2);
    if (rest === 'you') return 'iou';
    if (rest.startsWith('y')) return 'i' + rest.slice(1);
    if (rest === 'wu') return 'u';
    if (rest.startsWith('w')) {
      const r = 'u' + rest.slice(1);
      return r === 'uei' || r === 'uen' ? r : r === 'ui' ? 'uei' : r === 'un' ? 'uen' : r;
    }
    return rest;
  }
  if ('jqx'.includes(initial) && rest.startsWith('u')) rest = 'ü' + rest.slice(1);
  if (rest === 'iu') return 'iou';
  if (rest === 'ui') return 'uei';
  if (rest === 'un') return 'uen';
  return rest;
}

/** One pinyin syllable with tone number (e.g. "hang2", "de0", "lü4") → Kokoro phonemes. */
export function syllableToIpa(syl) {
  const m = /^([a-zü]+)([0-5])?$/.exec(syl.toLowerCase());
  if (!m) return null;
  const py = m[1];
  let tone = m[2] === undefined || m[2] === '0' ? 5 : Number(m[2]);
  const t = TONE[tone];
  let parts;
  if (INTERJECTION[py]) parts = INTERJECTION[py];
  else if (SYLLABIC[py]) parts = SYLLABIC[py];
  else {
    const initial = INITIALS.find((i) => py.startsWith(i) && py.length > i.length) || null;
    const fin = strictFinal(initial, py);
    let finals;
    if ((initial === 'zh' || initial === 'ch' || initial === 'sh' || initial === 'r') && AFTER_ZH_CH_SH_R[fin]) finals = AFTER_ZH_CH_SH_R[fin];
    else if ((initial === 'z' || initial === 'c' || initial === 's') && AFTER_Z_C_S[fin]) finals = AFTER_Z_C_S[fin];
    else finals = FINAL[fin];
    if (!finals) return null;
    parts = initial ? [INITIAL[initial], ...finals] : finals;
  }
  let out = parts.map((p) => p.replace('0', t)).join('');
  // retone(): syllabic ɻ̩ / ɹ̩ → ɨ ; legacy_call(): drop U+032F (non-syllabic mark)
  out = out.replace(/ɻ̩|ɹ̩/g, 'ɨ').replace(/̯/g, '');
  return out;
}

export function mapPunctuation(text) {
  return text
    .replace(/、/g, ', ').replace(/，/g, ', ')
    .replace(/。/g, '. ').replace(/．/g, '. ')
    .replace(/！/g, '! ').replace(/：/g, ': ').replace(/；/g, '; ').replace(/？/g, '? ')
    .replace(/«/g, ' “').replace(/»/g, '” ')
    .replace(/《/g, ' “').replace(/》/g, '” ')
    .replace(/「/g, ' “').replace(/」/g, '” ')
    .replace(/【/g, ' “').replace(/】/g, '” ')
    .replace(/（/g, ' (').replace(/）/g, ') ')
    .trim();
}

const HAN = /[一-鿿]/;
// English inside Chinese text: letters with inner spaces, apostrophes and hyphens (misaki 1.1's rule).
const EN_RUN = /[A-Za-z][A-Za-z '’-]*[A-Za-z]|[A-Za-z]/g;

/** Replace the English words of a non-Han run with their phonemes, padded so they stay separate words. */
function spliceEnglish(run, phonemes) {
  let i = 0;
  return run
    .replace(EN_RUN, () => ' ' + (phonemes[i++] || '').trim() + ' ')
    .replace(/ {2,}/g, ' ')
    .replace(/ +(?=[,.!?;:)”])/g, '');
}

/**
 * createZhG2P({ pinyin, en }) where pinyin is pinyin-pro's `pinyin` function.
 * Returns (text) => phoneme string.
 *
 * misaki's legacy path (the one Kokoro v1.0 was trained with) passes non-Chinese text through
 * unchanged, so English words reach the model as raw letters and are read as if they were IPA
 * ("Python" → p-y-t-h-o-n). With `en` (async (texts[]) → phonemes[]), English words are
 * phonemized by an English G2P instead and the returned function is async.
 */
export function createZhG2P({ pinyin, segmenter, toneSandhi = false, en = null }) {
  const sandhi = toneSandhi;
  const seg = segmenter || new Intl.Segmenter('zh', { granularity: 'word' });
  function hanSegment(segment) {
    // Pinyin for the whole run gives pinyin-pro the most context for polyphones.
    const pys = pinyin(segment, { toneType: 'num', type: 'array', toneSandhi: sandhi, nonZh: 'removed' });
    const chars = Array.from(segment);
    const perChar = chars.length === pys.length ? pys : chars.map((c) => pinyin(c, { toneType: 'num', type: 'array', toneSandhi: false })[0]);
    const words = [];
    let i = 0;
    for (const w of seg.segment(segment)) {
      const n = Array.from(w.segment).length;
      const ipa = perChar.slice(i, i + n).map((p) => syllableToIpa(p) ?? '').join('');
      if (ipa) words.push(ipa);
      i += n;
    }
    return words.join(' ');
  }
  function runs(text) {
    return Array.from(mapPunctuation(an2cn(text)).matchAll(/[一-鿿]+|[^一-鿿]+/g), (m) => m[0]);
  }
  if (!en) {
    return function zhG2P(text) {
      if (!text || !text.trim()) return '';
      return runs(text).map((r) => (HAN.test(r[0]) ? hanSegment(r) : r)).join('');
    };
  }
  return async function zhG2P(text) {
    if (!text || !text.trim()) return '';
    const parts = runs(text);
    const words = parts.filter((r) => !HAN.test(r[0])).flatMap((r) => r.match(EN_RUN) || []);
    const phon = words.length ? await en(words) : [];
    let k = 0;
    const out = parts.map((r) => {
      if (HAN.test(r[0])) return hanSegment(r);
      const n = (r.match(EN_RUN) || []).length;
      if (!n) return r;
      const s = spliceEnglish(r, phon.slice(k, k + n));
      k += n;
      return s;
    }).join('');
    return out.trim();
  };
}
