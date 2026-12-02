// The folder deck audio files are saved to. Chosen once with the File System Access API; the
// directory handle is kept in IndexedDB (handles are structured-cloneable). Chrome may ask the
// user to confirm access again later; ensurePermission() only prompts when called from a click.
const DB = 'present4u-folder';
const STORE = 'handles';
const KEY = 'deckAudio';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function op(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(r && r.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export const getFolder = () => op('readonly', (s) => s.get(KEY)).then((h) => h || null);
export const setFolder = (handle) => op('readwrite', (s) => s.put(handle, KEY));

/** Ask the user for a folder (needs a click) and remember it. */
export async function chooseFolder() {
  const handle = await window.showDirectoryPicker({ id: 'present4u-audio', mode: 'readwrite' });
  await setFolder(handle);
  return handle;
}

/** 'granted' | 'prompt' | 'denied'. With prompt=true (only from a click) asks the user if needed. */
export async function ensurePermission(handle, prompt = false) {
  if (!handle) return 'denied';
  if (typeof handle.queryPermission !== 'function') return 'granted'; // OPFS handles
  let state = await handle.queryPermission({ mode: 'readwrite' });
  if (state === 'prompt' && prompt) state = await handle.requestPermission({ mode: 'readwrite' });
  return state;
}

export async function writeFile(dir, name, blob) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
  return name;
}

/** The File for `name` in the folder, or null. */
export async function findFile(dir, name) {
  try { return await (await dir.getFileHandle(name)).getFile(); } catch (_) { return null; }
}
