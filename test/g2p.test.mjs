// Golden tests: our browser G2P ports vs misaki (Kokoro's official G2P).
// Fixtures come from scripts/make-g2p-fixtures.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pinyin } from 'pinyin-pro';
import kuromoji from 'kuromoji';
import ESpeakNg from 'espeak-ng';
import { createZhG2P, syllableToIpa } from '../extension/kokoro/g2p/zh.js';
import { an2cn } from '../extension/kokoro/g2p/zh-numbers.js';
import { createJaG2P, numberToKana } from '../extension/kokoro/g2p/ja.js';
import { createEspeakG2P } from '../extension/kokoro/g2p/espeak.js';
import { golden, compare } from './g2p-util.mjs';

const report = (r) => r.worst.slice(0, 5).map((w) => `\n  ${w.text}\n    ref : ${w.ref}\n    ours: ${w.ours}`).join('');

test('zh: pinyin syllables → IPA', () => {
  assert.equal(syllableToIpa('hang2'), 'xa↗ŋ');
  assert.equal(syllableToIpa('zhi1'), 'ꭧɨ→');
  assert.equal(syllableToIpa('si4'), 'sɨ↘');
  assert.equal(syllableToIpa('lü4'), 'ly↘');
  assert.equal(syllableToIpa('xue2'), 'ɕɥe↗');
  assert.equal(syllableToIpa('you3'), 'jou↓');
  assert.equal(syllableToIpa('wei4'), 'wei↘');
  assert.equal(syllableToIpa('de0'), 'tɤ');
  assert.equal(syllableToIpa('er2'), 'ɚ↗');
});

test('zh: numbers', () => {
  assert.equal(an2cn('增长了25%'), '增长了百分之二十五');
  assert.equal(an2cn('2024年'), '二零二四年');
  assert.equal(an2cn('3.14'), '三点一四');
  assert.equal(an2cn('105'), '一百零五');
  assert.equal(an2cn('12'), '十二');
  assert.equal(an2cn('82000000'), '八千二百万');
});

test('zh: matches misaki golden phonemes', () => {
  const g = createZhG2P({ pinyin });
  const chars = compare(golden('zh'), g, { ignoreSpaces: true });
  assert.ok(chars.score >= 0.99, `phoneme similarity ${chars.score.toFixed(4)}${report(chars)}`);
  const spaced = compare(golden('zh'), g);
  assert.ok(spaced.score >= 0.97, `with word spacing ${spaced.score.toFixed(4)}`);
});

test('zh: English words are phonemized by the English G2P, not passed as raw letters', async () => {
  const seen = [];
  const g = createZhG2P({ pinyin, en: async (words) => { seen.push(...words); return words.map((w) => `<${w.toLowerCase()}>`); } });
  assert.equal(await g('我们用Python和GPU训练模型。'), 'wo↓mən jʊ↘ŋ <python> xɤ↗ <gpu> ɕy↘nljɛ↘n mwo↗ɕi↗ŋ.');
  assert.deepEqual(seen, ['Python', 'GPU']);
  // Multi-word English stays one phrase; spacing before punctuation is dropped.
  assert.equal(await g('请看 Machine Learning，好吗？'), 'ʨʰi↓ŋkʰa↘n <machine learning>, xau↓ ma?');
  assert.equal(await g('Hello世界'), '<hello> ʂɨ↘ʨje↘');
  // Pure Chinese is unchanged from the legacy (misaki) output.
  const legacy = createZhG2P({ pinyin });
  for (const { text } of golden('zh')) assert.equal(await g(text), legacy(text), text);
});

test('zh: mixed text with a real English phonemizer has no raw Latin words left', async () => {
  const { phonemize } = await import('phonemizer');
  const g = createZhG2P({ pinyin, en: (words) => Promise.all(words.map(async (w) => (await phonemize(w, 'en-us')).join(' '))) });
  const out = await g('今天我们讨论 Python 和 machine learning 的 API。');
  assert.ok(!/Python|machine|learning|API/.test(out), out);
  assert.match(out, /pˈaɪθən/);
});

test('ja: numbers', () => {
  assert.equal(numberToKana('2024'), 'にせんにじゅうよん');
  assert.equal(numberToKana('300'), 'さんびゃく');
  assert.equal(numberToKana('18000'), 'いちまんはっせん');
});

test('ja: matches misaki golden phonemes', async () => {
  const tk = await new Promise((res, rej) => kuromoji.builder({ dicPath: 'node_modules/kuromoji/dict' }).build((e, t) => (e ? rej(e) : res(t))));
  const g = createJaG2P({ tokenize: (t) => tk.tokenize(t) });
  const chars = compare(golden('ja'), g, { ignoreSpaces: true });
  assert.ok(chars.score >= 0.98, `phoneme similarity ${chars.score.toFixed(4)}${report(chars)}`);
  const spaced = compare(golden('ja'), g);
  assert.ok(spaced.score >= 0.94, `with word spacing ${spaced.score.toFixed(4)}`);
});

async function runEspeak(voice, lines) {
  const e = await ESpeakNg({
    arguments: ['--phonout', 'generated', '-q', '--ipa', '--tie=^', '-v', voice, '-f', 'in.txt'], print() {}, printErr() {},
    preRun: [(M) => M.FS.writeFile('in.txt', lines.map((l) => l + '.').join('\n') + '\n')]
  });
  return e.FS.readFile('generated', { encoding: 'utf8' }).split('\n').slice(0, lines.length);
}

for (const [fixture, lang] of [['es', 'es'], ['fr-fr', 'fr'], ['it', 'it'], ['pt-br', 'pt-br'], ['hi', 'hi']]) {
  test(`espeak ${lang}: identical to misaki`, async () => {
    const g = createEspeakG2P({ runEspeak });
    for (const { text, phonemes } of golden(fixture)) assert.equal(await g(text, lang), phonemes, text);
  });
}
