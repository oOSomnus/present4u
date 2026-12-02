// Persistent audio cache (IndexedDB, extension origin) with a size cap and LRU eviction.
// Keys hash everything that changes the audio; speed and volume are applied at playback, so
// they are deliberately not part of the key.

// Bump when a G2P port changes, or when audio made by an earlier version is known to be bad,
// so old audio is regenerated. 2: q8 audio generated on WebGPU was garbage.
export const G2P_VERSION = 2;
// Phoneme-conversion version for one sentence, when a change only affects some text.
// zh 3: English words inside Chinese are phonemized as English instead of passed as raw letters;
// only sentences with Latin letters changed, so pure-Chinese audio keeps its key.
export function g2pVersion(lang, text) {
  if (lang === 'zh' && /[A-Za-z]/.test(text)) return 3;
  return G2P_VERSION;
}
const DB = 'present4u-audio';
const STORE = 'audio';

/** Pure: which entries to delete (least recently used first) to get under maxBytes. */
export function planEviction(entries, maxBytes) {
  let total = entries.reduce((n, e) => n + e.bytes, 0);
  if (total <= maxBytes) return [];
  const victims = [];
  for (const e of [...entries].sort((a, b) => a.lastUsed - b.lastUsed)) {
    if (total <= maxBytes) break;
    victims.push(e.key);
    total -= e.bytes;
  }
  return victims;
}

export function keySource({ dtype, voice, lang, text }) {
  return ['kokoro-v1.0', dtype, voice, lang, 'g2p' + g2pVersion(lang, text), text].join('|');
}

export async function cacheKey(parts) {
  const data = new TextEncoder().encode(keySource(parts));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore(STORE, { keyPath: 'key' });
      s.createIndex('lastUsed', 'lastUsed');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const tx = (db, mode, fn) => new Promise((resolve, reject) => {
  const t = db.transaction(STORE, mode);
  let result;
  t.oncomplete = () => resolve(result);
  t.onerror = () => reject(t.error);
  t.onabort = () => reject(t.error);
  result = fn(t.objectStore(STORE));
});

const reqP = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

export class AudioCache {
  constructor() { this.dbp = open(); this.maxBytes = 500 * 1024 * 1024; }

  async get(key) {
    const db = await this.dbp;
    const t = db.transaction(STORE, 'readwrite');
    const store = t.objectStore(STORE);
    const entry = await reqP(store.get(key));
    if (entry) { entry.lastUsed = Date.now(); store.put(entry); }
    return entry || null;
  }

  async has(key) {
    const db = await this.dbp;
    return !!(await reqP(db.transaction(STORE).objectStore(STORE).getKey(key)));
  }

  async put(key, blob, meta) {
    const db = await this.dbp;
    const entry = { key, blob, bytes: blob.size, createdAt: Date.now(), lastUsed: Date.now(), ...meta };
    await tx(db, 'readwrite', (s) => s.put(entry));
    await this.evict();
    return entry;
  }

  /** Read without touching lastUsed (exports shouldn't count as use). */
  async peek(key) {
    const db = await this.dbp;
    return (await reqP(db.transaction(STORE).objectStore(STORE).get(key))) || null;
  }

  /** Store many entries in one transaction and evict once afterwards. */
  async putMany(items) {
    if (!items.length) return 0;
    const db = await this.dbp;
    const now = Date.now();
    await tx(db, 'readwrite', (s) => {
      for (const { key, blob, meta } of items) s.put({ key, blob, bytes: blob.size, createdAt: now, lastUsed: now, ...meta });
    });
    await this.evict();
    return items.length;
  }

  async entries() {
    const db = await this.dbp;
    const out = [];
    await tx(db, 'readonly', (s) => {
      // Cursor over values but keep only the small fields (blobs are lazy references anyway).
      s.openCursor().onsuccess = (e) => {
        const c = e.target.result;
        if (!c) return;
        out.push({ key: c.value.key, bytes: c.value.bytes, lastUsed: c.value.lastUsed });
        c.continue();
      };
    });
    return out;
  }

  async evict() {
    const victims = planEviction(await this.entries(), this.maxBytes);
    if (!victims.length) return 0;
    const db = await this.dbp;
    await tx(db, 'readwrite', (s) => victims.forEach((k) => s.delete(k)));
    return victims.length;
  }

  async stats() {
    const e = await this.entries();
    return { count: e.length, bytes: e.reduce((n, x) => n + x.bytes, 0), maxBytes: this.maxBytes };
  }

  async clear() {
    const db = await this.dbp;
    await tx(db, 'readwrite', (s) => s.clear());
  }
}
