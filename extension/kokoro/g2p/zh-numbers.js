// Arabic numerals → Chinese reading, covering the common cases of cn2an.transform(text, 'an2cn'):
// percentages, years before 年, decimals, negatives and plain integers.
const DIGIT = '零一二三四五六七八九';
const SMALL = ['', '十', '百', '千'];
const BIG = ['', '万', '亿', '兆'];

function fourDigits(n) {
  // n: 0..9999 → reading without leading 零 handling (handled by caller)
  let out = '';
  let zero = false;
  for (let p = 3; p >= 0; p--) {
    const d = Math.floor(n / 10 ** p) % 10;
    if (d === 0) { if (out) zero = true; continue; }
    if (zero) { out += '零'; zero = false; }
    out += DIGIT[d] + SMALL[p];
  }
  return out;
}

export function intToChinese(str) {
  str = str.replace(/^0+(?=\d)/, '');
  if (str === '0') return '零';
  if (str.length > 16) return digitsToChinese(str);
  let n = BigInt(str);
  const groups = [];
  while (n > 0n) { groups.push(Number(n % 10000n)); n /= 10000n; }
  let out = '';
  for (let g = groups.length - 1; g >= 0; g--) {
    const v = groups[g];
    if (v === 0) { if (out && !out.endsWith('零')) out += '零'; continue; }
    if (out && v < 1000 && !out.endsWith('零')) out += '零';
    out += fourDigits(v) + BIG[g];
  }
  out = out.replace(/零+$/, '');
  // 一十X → 十X at the start (cn2an reads 10-19 as 十, 十一 …)
  return out.replace(/^一十/, '十');
}

export function digitsToChinese(str) {
  return Array.from(str, (c) => DIGIT[Number(c)] ?? c).join('');
}

function numberToChinese(s) {
  let sign = '';
  if (s.startsWith('-')) { sign = '负'; s = s.slice(1); }
  const [i, f] = s.split('.');
  let out = intToChinese(i || '0');
  if (f) out += '点' + digitsToChinese(f);
  return sign + out;
}

export function an2cn(text) {
  return String(text)
    .replace(/(\d+(?:\.\d+)?)\s*[%％]/g, (_, n) => '百分之' + numberToChinese(n))
    .replace(/(\d{2,4})(?=\s*年)/g, (_, y) => digitsToChinese(y))
    .replace(/-?\d+(?:\.\d+)?/g, (n) => numberToChinese(n));
}
