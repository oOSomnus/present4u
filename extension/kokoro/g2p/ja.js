// Japanese G2P for Kokoro-82M v1.0.
// Port of misaki's JAG2P "cutlet" path (the default Kokoro uses): kana readings from a
// morphological analyser → Hepburn-style IPA via the HEPBURN table, with cutlet's spacing and
// sokuon/hatsuon rules. misaki uses fugashi + UniDic; here kuromoji + IPADIC (injected) supplies
// the readings, which follow the same conventions (ー for long vowels, は→ワ as a particle).
import { HEPBURN, KATAKANA_EXT } from './ja-table.js';

const SUTEGANA = new Set('ゃゅょぁぃぅぇぉ');
const ODORI = new Set('〃々ゝゞヽ');

export function kata2hira(s) {
  return String(s).replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/* ---------------- numbers → hiragana (num2kana) ---------------- */
const DIG = ['ゼロ', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう'];
function under10000(n) {
  if (n === 0) return '';
  const th = Math.floor(n / 1000), hu = Math.floor(n / 100) % 10, te = Math.floor(n / 10) % 10, on = n % 10;
  let out = '';
  if (th) out += th === 1 ? 'せん' : th === 3 ? 'さんぜん' : th === 8 ? 'はっせん' : DIG[th] + 'せん';
  if (hu) out += hu === 1 ? 'ひゃく' : hu === 3 ? 'さんびゃく' : hu === 6 ? 'ろっぴゃく' : hu === 8 ? 'はっぴゃく' : DIG[hu] + 'ひゃく';
  if (te) out += (te === 1 ? '' : DIG[te]) + 'じゅう';
  if (on) out += DIG[on];
  return out;
}
export function numberToKana(str) {
  str = str.replace(/^0+(?=\d)/, '');
  if (str === '0') return 'ゼロ';
  if (str.length > 16) return Array.from(str, (c) => DIG[+c]).join('');
  let n = BigInt(str);
  const units = ['', 'まん', 'おく', 'ちょう'];
  const parts = [];
  for (let i = 0; n > 0n; i++) {
    const g = Number(n % 10000n);
    if (g) parts.unshift(under10000(g) + units[i]);
    n /= 10000n;
  }
  return parts.join('');
}

/* ---------------- cutlet port ---------------- */
function normalizeText(text) {
  text = text.replace(/[〜～](?=\d)/g, 'から');
  for (const [k, v] of Object.entries(KATAKANA_EXT)) text = text.split(k).join(v);
  // NFKC also covers mojimoji's full-width→half-width ASCII and half-width→full-width kana.
  text = text.normalize('NFKC');
  return text.replace(/\d+|\D+/g, (t) => (/^\d+$/.test(t) ? ' ' + numberToKana(t) : t));
}

function isAscii(s) { return /^[\x00-\x7F]*$/.test(s); }

function addDakuten(kk) {
  const i = 'かきくけこさしすせそたちつてとはひふへほ'.indexOf(kk);
  return i < 0 ? null : 'がぎぐげござじずぜぞだぢづでどばびぶべぼ'[i];
}

function singleMapping(pk, kk, nk) {
  if (ODORI.has(kk)) {
    if ('ゝヽ'.includes(kk)) return pk || '';
    if ('ゞヾ'.includes(kk)) { const v = pk && addDakuten(pk); return v ? HEPBURN[v] : ''; }
    return '';
  }
  if (pk && HEPBURN[pk + kk] !== undefined) return HEPBURN[pk + kk];
  if (nk && HEPBURN[kk + nk] !== undefined) return '';
  if (nk && SUTEGANA.has(nk)) {
    if (kk === 'っ') return '';
    const base = HEPBURN[kk];
    return base === undefined ? '' : base.slice(0, -1) + HEPBURN[nk];
  }
  if (SUTEGANA.has(kk)) return '';
  if (kk === 'ー') return 'ː';
  if (kk === 'っ') return 'ʔ';
  if (kk === 'ん') {
    const t = nk && HEPBURN[nk];
    if (t) {
      if ('mpb'.includes(t[0])) return 'm';
      if ('kɡ'.includes(t[0])) return 'ŋ';
      if (t.startsWith('ɲ') || t.startsWith('ʨ') || t.startsWith('ʥ')) return 'ɲ';
      if ('ntdɾz'.includes(t[0])) return 'n';
    }
    return 'ɴ';
  }
  return HEPBURN[kk] ?? '';
}

function romajiWord(word) {
  const surface = word.surface;
  if (isAscii(surface)) return surface;
  if (word.charType === 3) return Array.from(surface, (c) => HEPBURN[c] ?? c).join('');
  if (word.charType !== 6) return '';
  const hira = Array.from(word.hira);
  let out = '';
  for (let i = 0; i < hira.length; i++) out += singleMapping(hira[i - 1], hira[i], hira[i + 1]);
  return out;
}

const SYMBOL_RE = /^[\p{P}\p{S}\s]+$/u;
const KATAKANA_RE = /^[゠-ヿー]+$/;

/**
 * kuromoji token → cutlet Word. charType follows cutlet: 6 for known words and katakana,
 * 3 for symbols, otherwise "unknown" (which cutlet silently drops).
 */
function toWord(t) {
  const surface = t.surface_form;
  const pron = t.pronunciation && t.pronunciation !== '*' ? t.pronunciation : (t.reading && t.reading !== '*' ? t.reading : surface);
  let charType;
  if (t.word_type === 'KNOWN' || KATAKANA_RE.test(surface)) charType = 6;
  else if (SYMBOL_RE.test(surface) || t.pos === '記号') charType = 3;
  else charType = 2;
  return { surface, hira: lengthen(kata2hira(pron), t.pos), charType };
}

const E_ROW = new Set('えけげせぜてでねへべぺめれ');
const O_ROW = new Set('おこごそぞとどのほぼぽもよろょ');
const I_ROW = new Set('いきぎしじちぢにひびぴみり');
/**
 * UniDic's pronunciation field writes long vowels as ー (説明 セツメー, 美しい ウツクシー,
 * ましょう マショー); IPADIC often keeps the kana (セツメイ). Normalise to UniDic's form, but leave
 * verb endings alone (思う stays オモウ).
 */
function lengthen(hira, pos) {
  const chars = Array.from(hira);
  for (let i = 1; i < chars.length; i++) {
    const p = chars[i - 1], c = chars[i];
    const isLast = i === chars.length - 1;
    if (c === 'い' && (E_ROW.has(p) || (I_ROW.has(p) && isLast && pos !== '動詞'))) chars[i] = 'ー';
    else if (c === 'う' && O_ROW.has(p) && !(isLast && pos === '動詞')) chars[i] = 'ー';
  }
  return chars.join('');
}

function romajiTokens(words, jaWords) {
  // Merge runs of same-type words that form a dictionary word (cutlet's JA_WORDS grouping).
  if (jaWords && jaWords.size) {
    const groups = [];
    let i = 0;
    while (i < words.length) {
      let z = i + 1;
      while (z < words.length && words[z].charType === words[i].charType) z++;
      let j = null;
      for (let k = z; k > i; k--) {
        if (jaWords.has(words.slice(i, k).map((w) => w.surface).join(''))) { j = k; break; }
      }
      if (j === null) { groups.push([words[i]]); i++; } else { groups.push(words.slice(i, j)); i = j; }
    }
    words = groups.map((g) => ({ surface: g.map((w) => w.surface).join(''), hira: g.map((w) => w.hira).join(''), charType: g[0].charType }));
  }
  const out = [];
  for (const word of words) {
    const po = out[out.length - 1];
    const roma = romajiWord(word);
    const tok = { surface: roma, space: false };
    const s = word.surface;
    if ('「『«'.includes(s) && s || (roma && '(['.includes(roma))) {
      if (po) po.space = true;
    } else if (('」』»'.includes(s) && s) || (roma && ']).,?!:'.includes(roma))) {
      if (po) po.space = false;
      tok.space = true;
    } else if (roma === ' ') {
      tok.space = false;
    } else {
      tok.space = true;
    }
    out.push(tok);
  }
  for (const t of out) t.surface = t.surface.replace(/っ/g, '');
  return out;
}

/**
 * createJaG2P({ tokenize, jaWords? }) where tokenize(text) → kuromoji tokens and jaWords is an
 * optional Set of dictionary words (misaki's ja_words.txt) used only for word spacing.
 */
export function createJaG2P({ tokenize, jaWords }) {
  return function jaG2P(text) {
    if (!text) return '';
    text = normalizeText(text);
    const toks = tokenize(text);
    const words = toks.map(toWord);
    // Auxiliary う after an o-row kana in the previous token (ましょ+う) is a long vowel too.
    for (let i = 1; i < words.length; i++) {
      if (words[i].hira === 'う' && toks[i].pos === '助動詞' && O_ROW.has(Array.from(words[i - 1].hira).pop())) words[i].hira = 'ー';
    }
    const tokens = romajiTokens(words, jaWords);
    const out = tokens.map((t) => t.surface + (t.space ? ' ' : '')).join('');
    let ps = out.trim().replace(/\s+/g, ' ').replace(/\(/g, '«').replace(/\)/g, '»');
    ps = ps.replace(/(?<![!",.:;?»—…”]) (?=ʔ)|(?<=ʔ) (?!["«“])/g, '');
    return ps;
  };
}
