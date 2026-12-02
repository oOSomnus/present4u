// Deck audio bundle (.p4uaudio): one file with every Kokoro clip of a deck, so the audio can be
// kept outside the size-capped cache and imported back later.
//
//   "P4UAUDIO" (8 bytes) · uint32 LE manifest length · manifest JSON (UTF-8) · clip bytes…
//
// The manifest lists each clip with its sentence and the fields that make up its cache key, plus
// the clip's byte range in the data that follows the manifest.
import { cacheKey } from './cache.js';

export const MAGIC = 'P4UAUDIO';
export const FORMAT = 1;
export const EXTENSION = '.p4uaudio';

/**
 * entries: [{ key, dtype, voice, lang, text, slide, durationMs, blob }]
 * meta: { deck: { title, url } }
 * Returns a Blob; clip blobs are referenced, not copied.
 */
export function encodeBundle(meta, entries) {
  let offset = 0;
  const list = entries.map((e) => {
    const row = { key: e.key, dtype: e.dtype, voice: e.voice, lang: e.lang, text: e.text, slide: e.slide ?? null, durationMs: e.durationMs || 0, offset, length: e.blob.size };
    offset += e.blob.size;
    return row;
  });
  const manifest = { format: FORMAT, createdAt: new Date().toISOString(), model: 'kokoro-v1.0', deck: meta.deck || {}, entries: list };
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  const head = new Uint8Array(12);
  head.set(new TextEncoder().encode(MAGIC), 0);
  new DataView(head.buffer).setUint32(8, json.length, true);
  return new Blob([head, json, ...entries.map((e) => e.blob)], { type: 'application/octet-stream' });
}

/** Returns { manifest, entries: [{ ...row, blob }] }; throws on anything that isn't a bundle. */
export async function decodeBundle(blob) {
  if (blob.size < 12) throw new Error('Not a Present4U audio file');
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (new TextDecoder().decode(head.subarray(0, 8)) !== MAGIC) throw new Error('Not a Present4U audio file');
  const len = new DataView(head.buffer).getUint32(8, true);
  if (12 + len > blob.size) throw new Error('The audio file is truncated');
  let manifest;
  try { manifest = JSON.parse(await blob.slice(12, 12 + len).text()); } catch (_) { throw new Error('The audio file is damaged'); }
  if (!manifest || manifest.format !== FORMAT || !Array.isArray(manifest.entries)) throw new Error('Unsupported audio file version');
  const base = 12 + len;
  const entries = manifest.entries.map((row) => {
    if (base + row.offset + row.length > blob.size) throw new Error('The audio file is truncated');
    return { ...row, blob: blob.slice(base + row.offset, base + row.offset + row.length, 'audio/wav') };
  });
  return { manifest, entries };
}

/** Split decoded entries into ones whose key still matches the current cache key, and outdated ones. */
export async function validEntries(entries) {
  const ok = [];
  let outdated = 0;
  for (const e of entries) {
    if (e.key && e.key === (await cacheKey(e))) ok.push(e);
    else outdated++;
  }
  return { ok, outdated };
}

/**
 * Import a bundle into an AudioCache. Clips already cached are left alone; clips made by an
 * older G2P version are skipped (their key changed, so they would never be used).
 * Returns { manifest, imported, already, outdated, bytes }.
 */
export async function importBundle(cache, blob) {
  const { manifest, entries } = await decodeBundle(blob);
  const { ok, outdated } = await validEntries(entries);
  const fresh = [];
  for (const e of ok) if (!(await cache.has(e.key))) fresh.push(e);
  await cache.putMany(fresh.map((e) => ({ key: e.key, blob: e.blob, meta: { durationMs: e.durationMs, lang: e.lang, voice: e.voice } })));
  return { manifest, imported: fresh.length, already: ok.length - fresh.length, outdated, bytes: fresh.reduce((n, e) => n + e.blob.size, 0) };
}

/** One-line summary of an importBundle() result. */
export function importSummary(r) {
  const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  let msg = `Imported ${n(r.imported, 'sentence')}`;
  if (r.already) msg += `, ${r.already} already cached`;
  if (r.outdated) msg += `, ${r.outdated} skipped (made by an older version, will be generated again)`;
  return msg + '.';
}

/** Short stable id for a deck URL (hash ignored): first 8 hex chars of SHA-256. */
export async function deckId(url) {
  const clean = String(url || '').replace(/#.*$/, '');
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(clean));
  return Array.from(new Uint8Array(d).subarray(0, 4), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function bundleName(title, id) {
  const safe = String(title || 'deck').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'deck';
  return `${safe} - ${id}${EXTENSION}`;
}
