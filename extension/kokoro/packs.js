// Language-pack installer (runs in the offscreen document; uses fetch + Cache Storage).
import { CACHES, MODELS, LANGS, LANG_BY_ID, VOICE_BYTES, modelUrl, voiceUrl, mirrored } from './catalog.js';

async function cachedKeys(name) {
  try { return new Set((await (await caches.open(name)).keys()).map((r) => r.url)); } catch (_) { return new Set(); }
}

/** What is installed right now, derived from the caches themselves (single source of truth). */
export async function packStatus() {
  const [model, voices, packs] = await Promise.all([cachedKeys(CACHES.model), cachedKeys(CACHES.voices), cachedKeys(CACHES.packs)]);
  const core = Object.entries(MODELS).filter(([, m]) => m.files.every((f) => model.has(modelUrl(f)))).map(([k]) => k);
  const langs = {};
  for (const l of LANGS) {
    const v = l.voices.filter((id) => voices.has(voiceUrl(id)));
    const extrasOk = !l.extras || l.extras.files.every((u) => packs.has(u));
    if (v.length && extrasOk) langs[l.id] = v;
  }
  const partial = {};
  for (const l of LANGS) if (l.extras && l.extras.files.some((u) => packs.has(u)) && !l.extras.files.every((u) => packs.has(u))) partial[l.id] = true;
  return { core, langs, partial };
}

/** Plan the downloads for a request: { core?: 'q8'|'fp32', langs?: { [id]: [voiceIds] } } */
export async function planInstall(req) {
  const [model, voices, packs] = await Promise.all([cachedKeys(CACHES.model), cachedKeys(CACHES.voices), cachedKeys(CACHES.packs)]);
  const items = [];
  if (req.core) {
    const m = MODELS[req.core];
    for (const f of m.files) {
      const url = modelUrl(f);
      if (!model.has(url)) items.push({ url, cache: CACHES.model, bytes: f.endsWith('.onnx') ? m.bytes : 4000 });
    }
  }
  for (const [id, vs] of Object.entries(req.langs || {})) {
    const l = LANG_BY_ID[id];
    if (!l) continue;
    for (const v of vs) {
      if (l.voices.includes(v) && !voices.has(voiceUrl(v))) items.push({ url: voiceUrl(v), cache: CACHES.voices, bytes: VOICE_BYTES });
    }
    if (l.extras) {
      const per = l.extras.bytes / l.extras.files.length;
      for (const u of l.extras.files) if (!packs.has(u)) items.push({ url: u, cache: CACHES.packs, bytes: per });
    }
  }
  return items;
}

/**
 * Download planned items. onProgress({ loaded, total, file }) is called as bytes arrive.
 * Files land in Cache Storage under their canonical URL, fetched through `mirror` if given.
 */
export async function install(req, { mirror, signal, onProgress } = {}) {
  const items = await planInstall(req);
  const total = items.reduce((n, i) => n + i.bytes, 0);
  let done = 0;
  for (const item of items) {
    if (signal && signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    const res = await fetch(mirrored(item.url, mirror), { signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`Download failed (${res.status}) for ${item.url.split('/').pop()}`);
    const size = Number(res.headers.get('content-length')) || item.bytes;
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      chunks.push(value);
      got += value.length;
      onProgress && onProgress({ loaded: done + Math.min(got, size), total, file: item.url.split('/').pop() });
    }
    const blob = new Blob(chunks);
    const headers = { 'content-type': res.headers.get('content-type') || 'application/octet-stream', 'content-length': String(blob.size) };
    await (await caches.open(item.cache)).put(item.url, new Response(blob, { headers }));
    done += item.bytes;
  }
  onProgress && onProgress({ loaded: total, total, file: null });
  return items.length;
}

/** Remove: { core?: dtype } or { lang: id, voices?: [ids] } (all voices + extras if voices omitted). */
export async function remove(req) {
  if (req.core) {
    const c = await caches.open(CACHES.model);
    const keep = new Set(Object.entries(MODELS).filter(([k]) => k !== req.core).flatMap(([, m]) => m.files));
    for (const f of MODELS[req.core].files) if (!keep.has(f)) await c.delete(modelUrl(f));
  }
  if (req.lang) {
    const l = LANG_BY_ID[req.lang];
    const vs = req.voices || l.voices;
    const c = await caches.open(CACHES.voices);
    for (const v of vs) await c.delete(voiceUrl(v));
    if (!req.voices && l.extras) {
      const p = await caches.open(CACHES.packs);
      for (const u of l.extras.files) await p.delete(u);
    }
  }
}

export async function storageEstimate() {
  try { return await navigator.storage.estimate(); } catch (_) { return null; }
}
