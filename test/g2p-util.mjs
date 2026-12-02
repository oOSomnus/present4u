// Shared helpers for the G2P golden tests.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'g2p');
export const golden = (lang) => JSON.parse(fs.readFileSync(path.join(FIX, `${lang}.json`), 'utf8'));

export function levenshtein(a, b) {
  a = Array.from(a); b = Array.from(b);
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
export const similarity = (a, b) => 1 - levenshtein(a, b) / Math.max(1, Array.from(a).length, Array.from(b).length);

/** Corpus-level similarity: 1 - total edits / total length. Also returns the worst cases. */
export function compare(cases, g2p, { ignoreSpaces = false } = {}) {
  let edits = 0, len = 0;
  const rows = [];
  for (const { text, phonemes } of cases) {
    let ours = g2p(text);
    let ref = phonemes;
    if (ignoreSpaces) { ours = ours.replace(/\s+/g, ''); ref = ref.replace(/\s+/g, ''); }
    const e = levenshtein(ours, ref);
    edits += e; len += Math.max(Array.from(ref).length, Array.from(ours).length);
    rows.push({ text, ref, ours, e });
  }
  rows.sort((x, y) => y.e - x.e);
  return { score: 1 - edits / Math.max(1, len), worst: rows.filter((r) => r.e > 0) };
}
