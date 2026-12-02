import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeBundle, decodeBundle, validEntries, deckId, bundleName, MAGIC } from '../extension/kokoro/bundle.js';
import { cacheKey } from '../extension/kokoro/cache.js';

async function entry(text, bytes, extra = {}) {
  const f = { dtype: 'q8', voice: 'zf_xiaobei', lang: 'zh', text };
  return { ...f, key: await cacheKey(f), slide: 1, durationMs: 1200, blob: new Blob([new Uint8Array(bytes)]), ...extra };
}

test('bundle round trip keeps every clip, its sentence and its bytes', async () => {
  const a = await entry('大家好。', [1, 2, 3]);
  const b = await entry('我们用 Python。', [4, 5, 6, 7, 8], { slide: 2 });
  const blob = encodeBundle({ deck: { title: 'Demo', url: 'http://x/a.html' } }, [a, b]);
  assert.equal(await blob.slice(0, 8).text(), MAGIC);
  const { manifest, entries } = await decodeBundle(blob);
  assert.equal(manifest.deck.title, 'Demo');
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((e) => [e.text, e.slide, e.key]), [[a.text, 1, a.key], [b.text, 2, b.key]]);
  assert.deepEqual([...new Uint8Array(await entries[1].blob.arrayBuffer())], [4, 5, 6, 7, 8]);
  assert.equal(entries[1].offset, 3);
});

test('import skips clips whose key no longer matches (older G2P version)', async () => {
  const good = await entry('大家好。', [1]);
  const old = await entry('旧的。', [2], { key: 'f'.repeat(64) });
  const { entries } = await decodeBundle(encodeBundle({ deck: {} }, [good, old]));
  const { ok, outdated } = await validEntries(entries);
  assert.deepEqual(ok.map((e) => e.text), ['大家好。']);
  assert.equal(outdated, 1);
});

test('decode rejects other files and truncated bundles', async () => {
  await assert.rejects(decodeBundle(new Blob(['RIFF....WAVEfmt '])), /Not a Present4U/);
  const full = encodeBundle({ deck: {} }, [await entry('一。', [1, 2, 3, 4])]);
  await assert.rejects(decodeBundle(full.slice(0, full.size - 2)), /truncated/);
});

test('deck id ignores the hash; file names are safe', async () => {
  assert.equal(await deckId('http://x/a.html#/3'), await deckId('http://x/a.html'));
  assert.match(await deckId('http://x/a.html'), /^[0-9a-f]{8}$/);
  assert.equal(bundleName('Q3: plan / "draft"', 'abcd1234'), 'Q3 plan draft - abcd1234.p4uaudio');
  assert.equal(bundleName('', 'abcd1234'), 'deck - abcd1234.p4uaudio');
});
