import test from 'node:test';
import assert from 'node:assert/strict';
import { planEviction, cacheKey, keySource, G2P_VERSION, g2pVersion } from '../extension/kokoro/cache.js';
import { langBytes, mirrored, voiceUrl, VOICE_BYTES, LANGS } from '../extension/kokoro/catalog.js';

test('planEviction removes least-recently-used entries until under the cap', () => {
  const e = [
    { key: 'a', bytes: 40, lastUsed: 3 },
    { key: 'b', bytes: 40, lastUsed: 1 },
    { key: 'c', bytes: 40, lastUsed: 2 }
  ];
  assert.deepEqual(planEviction(e, 200), []);
  assert.deepEqual(planEviction(e, 100), ['b']);
  assert.deepEqual(planEviction(e, 40), ['b', 'c']);
  assert.deepEqual(planEviction(e, 0), ['b', 'c', 'a']);
});

test('cache key covers voice, language, model, G2P version and text but not speed', async () => {
  const base = { dtype: 'q8', voice: 'af_heart', lang: 'en-us', text: 'Hello.' };
  const k = await cacheKey(base);
  assert.match(k, /^[0-9a-f]{64}$/);
  assert.equal(await cacheKey({ ...base, rate: 2 }), k);
  for (const change of [{ dtype: 'fp32' }, { voice: 'am_michael' }, { lang: 'en-gb' }, { text: 'Hello!' }]) {
    assert.notEqual(await cacheKey({ ...base, ...change }), k, JSON.stringify(change));
  }
  assert.ok(keySource(base).includes('g2p' + G2P_VERSION));
});

test('only Chinese sentences with English words move to the new G2P version', () => {
  assert.equal(g2pVersion('zh', '大家好。'), G2P_VERSION);
  assert.equal(g2pVersion('zh', '我们用 Python 训练。'), 3);
  assert.equal(g2pVersion('es', 'Hola Python.'), G2P_VERSION);
  assert.ok(keySource({ dtype: 'q8', voice: 'zf_xiaobei', lang: 'zh', text: '大家好。' }).includes('|g2p2|'));
});

test('catalog: sizes, URLs and mirrors', () => {
  assert.equal(langBytes('es', ['ef_dora', 'em_alex']), 2 * VOICE_BYTES);
  assert.ok(langBytes('ja', ['jf_alpha']) > 19e6, 'Japanese includes the dictionary');
  assert.equal(voiceUrl('zf_xiaobei'), 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/zf_xiaobei.bin');
  assert.equal(mirrored('https://huggingface.co/x/y.bin', 'http://127.0.0.1:9/'), 'http://127.0.0.1:9/huggingface.co/x/y.bin');
  assert.equal(mirrored('https://a/b', null), 'https://a/b');
  for (const l of LANGS) for (const d of l.defaults) assert.ok(l.voices.includes(d), `${l.id} default ${d}`);
});
