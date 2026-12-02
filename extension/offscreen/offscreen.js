// Present4U offscreen document: Kokoro engine host, audio cache, playback.
// Talks to the service worker with chrome.runtime messages:
//   in : { target: 'offscreen', op, config, ...args }            (sendResponse for replies)
//   out: { p4u: true, type: 'tts-event', tabId, runId, event, ... } (relayed to the tab)
//        { p4u: true, type: 'packs-progress', ... }               (options page listens)
import { AudioCache, cacheKey } from '../kokoro/cache.js';
import { packStatus, install, remove, storageEstimate } from '../kokoro/packs.js';
import { LANG_BY_ID } from '../kokoro/catalog.js';

const cache = new AudioCache();
let config = { dtype: 'q8', device: 'auto', threads: 0, cacheMaxMB: 500, mirror: null };
const LOOKAHEAD = 4;  // sentences synthesized ahead of the one playing
const RECENT_MAX = 20; // syntheses kept for the "current speed" figure

/* ---------------- stats (localStorage is shared with the options page) ---------------- */
const STATS_KEY = 'present4u.ttsStats';
// recent: the last RECENT_MAX syntheses under the current engine settings, [{ s: audio seconds, ms }].
const stats = Object.assign({ hits: 0, misses: 0, sentences: 0, secondsGenerated: 0, synthMs: 0, recent: [], recentKey: null }, JSON.parse(localStorage.getItem(STATS_KEY) || '{}'));
if (!Array.isArray(stats.recent)) stats.recent = [];
let statsTimer = null;
function saveStats() {
  clearTimeout(statsTimer);
  statsTimer = setTimeout(() => localStorage.setItem(STATS_KEY, JSON.stringify(stats)), 500);
}
function bump(k, n = 1) {
  stats[k] += n;
  saveStats();
}
function recordSynth(audioSeconds, ms) {
  if (stats.recentKey !== loadedKey) { stats.recent = []; stats.recentKey = loadedKey; }
  stats.recent.push({ s: audioSeconds, ms });
  if (stats.recent.length > RECENT_MAX) stats.recent.splice(0, stats.recent.length - RECENT_MAX);
  saveStats();
}

/* ---------------- worker RPC ---------------- */
let worker = null;
let rpcId = 0;
const pending = new Map();
function engineKey(c) { return c.dtype + '|' + c.device + '|' + (c.threads || 0); }
function killWorker() {
  if (!worker) return;
  worker.terminate();
  worker = null;
  const err = new Error('Engine restarted');
  for (const p of pending.values()) p.reject(err);
  pending.clear();
  loadedKey = null;
}
function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('../kokoro/engine.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const { id, ok, result, error } = e.data;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    ok ? p.resolve(result) : p.reject(new Error(error));
  };
  worker.onerror = (e) => {
    const err = new Error('Engine crashed: ' + (e.message || 'unknown'));
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    worker = null;
    loadedKey = null;
    loading = null;
  };
  return worker;
}
function rpc(op, args = {}, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++rpcId;
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, op, ...args }, transfer);
  });
}

let loadedKey = null;
let loading = null;
let workerThreads = null; // the thread setting the current worker was started with
let deviceInfo = null;
async function ensureLoaded() {
  const key = engineKey(config);
  if (loadedKey === key) return deviceInfo;
  // ONNX Runtime fixes its thread pool when the worker first loads, so a new count needs a new
  // worker. ensureLoaded only runs between syntheses, so nothing is cut off.
  if (!loading && worker && workerThreads !== (config.threads || 0)) killWorker();
  if (!loading) {
    workerThreads = config.threads || 0;
    loading = rpc('load', { dtype: config.dtype, device: config.device, threads: config.threads || 0 })
      .then((r) => { loadedKey = key; deviceInfo = r; return r; })
      .finally(() => { loading = null; });
  }
  return loading;
}

/* ---------------- synthesis queue (priorities, dedupe) ---------------- */
const PRI = { high: 0, normal: 1, low: 2 };
let seqCounter = 0;
const queue = [];
const inflight = new Map(); // key → promise<entry>
let busy = false;

function getAudio({ text, lang, voice }, priority = 'normal', run = null) {
  return (async () => {
    const key = await cacheKey({ dtype: config.dtype, voice, lang, text });
    const hit = await cache.get(key);
    if (hit) { bump('hits'); return hit; }
    if (inflight.has(key)) {
      const job = queue.find((j) => j.key === key);
      if (job && PRI[priority] < PRI[job.priority]) { job.priority = priority; job.run = run || job.run; sortQueue(); }
      return inflight.get(key);
    }
    const p = new Promise((resolve, reject) => {
      queue.push({ key, text, lang, voice, priority, run, resolve, reject, seq: ++seqCounter });
      sortQueue();
      pump();
    });
    inflight.set(key, p);
    p.finally(() => inflight.delete(key)).catch(() => {});
    return p;
  })();
}
function sortQueue() { queue.sort((a, b) => PRI[a.priority] - PRI[b.priority] || a.seq - b.seq); }

async function pump() {
  if (busy) return;
  const job = queue.shift();
  if (!job) return;
  busy = true;
  try {
    await ensureLoaded();
    deckMark(job.key, 'generating');
    const t0 = performance.now();
    const r = await rpc('synth', { text: job.text, lang: job.lang, voice: job.voice });
    const ms = performance.now() - t0;
    bump('misses'); bump('sentences'); bump('synthMs', ms); bump('secondsGenerated', (r.durationMs || 0) / 1000);
    if (r.durationMs) recordSynth(r.durationMs / 1000, ms);
    deckTiming(job.key, (r.durationMs || 0) / 1000, ms);
    if (!r.wav) { job.resolve(null); return; }
    const blob = new Blob([r.wav], { type: 'audio/wav' });
    const entry = await cache.put(job.key, blob, { durationMs: r.durationMs, lang: job.lang, voice: job.voice });
    job.resolve(entry);
  } catch (e) {
    job.reject(e);
  } finally {
    busy = false;
    pump();
  }
}

/** A replaced run's queued lookahead is no longer urgent: let the new slide's work go first. */
function demoteRun(r) {
  let changed = false;
  for (const j of queue) if (j.run === r && j.priority === 'normal') { j.priority = 'low'; changed = true; }
  if (changed) sortQueue();
}

function dropLowPriority() {
  for (let i = queue.length - 1; i >= 0; i--) {
    if (queue[i].priority === 'low') { queue[i].reject(new Error('cancelled')); queue.splice(i, 1); }
  }
}

/* ---------------- playback ---------------- */
let run = null;

function emit(r, event, extra = {}) {
  chrome.runtime.sendMessage({ p4u: true, type: 'tts-event', tabId: r.tabId, runId: r.runId, event, ...extra }).catch(() => {});
}

function stopRun(r, reason) {
  if (!r || r.done) return;
  r.done = true;
  clearTimeout(r.timer);
  if (r.audio) { r.audio.pause(); r.audio.src = ''; }
  if (r.url) URL.revokeObjectURL(r.url);
  if (run === r) run = null;
  if (reason) emit(r, 'done', { completed: reason === 'completed', reason });
}

function aheadSpeech(r, from, n) {
  const out = [];
  for (let i = from; i < r.segments.length && out.length < n; i++) if (r.segments[i].type === 'speech') out.push(r.segments[i]);
  return out;
}

async function playNext(r) {
  if (r.done || r.paused) return;
  if (r.idx >= r.segments.length) return stopRun(r, 'completed');
  const seg = r.segments[r.idx];
  if (seg.type === 'pause') {
    r.pauseLeft = r.pauseLeft ?? seg.ms;
    r.pauseStart = performance.now();
    r.timer = setTimeout(() => { r.pauseLeft = null; r.idx++; playNext(r); }, r.pauseLeft);
    return;
  }
  let entry;
  try {
    const key = await cacheKey({ dtype: config.dtype, voice: r.voice, lang: r.lang, text: seg.text });
    if (!(await cache.has(key))) emit(r, 'preparing', { index: r.idx });
    entry = await getAudio({ text: seg.text, lang: r.lang, voice: r.voice }, 'high', r);
  } catch (e) {
    if (r.done) return;
    emit(r, 'error', { index: r.idx, message: e.message });
    return stopRun(r, null);
  }
  if (r.done) return;
  // The current sentence has its audio: queue the next ones now, so they are generated while it plays.
  for (const next of aheadSpeech(r, r.idx + 1, LOOKAHEAD)) {
    getAudio({ text: next.text, lang: r.lang, voice: r.voice }, 'normal', r).catch(() => {});
  }
  if (!entry) { r.idx++; return playNext(r); }
  if (r.url) URL.revokeObjectURL(r.url);
  r.url = URL.createObjectURL(entry.blob);
  const audio = r.audio || (r.audio = new Audio());
  audio.src = r.url;
  audio.preservesPitch = true;
  audio.playbackRate = r.rate;
  audio.volume = r.volume;
  audio.onended = () => { if (!r.done) { r.idx++; playNext(r); } };
  audio.onerror = () => { if (!r.done) { emit(r, 'error', { index: r.idx, message: 'playback failed' }); stopRun(r, null); } };
  const index = r.idx;
  audio.onplaying = () => {
    if (r.done || r.lastChunk === index) return;
    r.lastChunk = index;
    emit(r, 'chunk', { index, text: seg.text });
  };
  if (r.paused) return;
  try { await audio.play(); } catch (e) {
    if (!r.done && !r.paused) { emit(r, 'error', { index: r.idx, message: e.message }); stopRun(r, null); }
  }
}

/* ---------------- whole-deck generation job ----------------
 * Lives here, not in a page, so it keeps running (and can be watched again) when the popup or
 * the deck audio window is closed. Pages get { p4u, type: 'deck-job', job } broadcasts. */
let deckJob = null;
let deckTimer = null;
let deckLastEmit = 0;

/** Rough spoken length of a sentence, for estimates before any audio exists. */
function estSeconds(text) { return text.length / (/[\u3040-\u30ff\u4e00-\u9fff]/.test(text) ? 5 : 14); }
const BYTES_PER_SECOND = 24000 * 2; // 24 kHz 16-bit mono WAV

function deckItemsFor(key) { return (deckJob && deckJob.byKey.get(key)) || null; }
function deckMark(key, state, durationMs) {
  const list = deckItemsFor(key);
  if (!list) return;
  let changed = false;
  for (const it of list) {
    if (it.state === 'cached' || it.state === 'done') continue;
    it.state = state;
    if (durationMs != null) it.durationMs = durationMs;
    changed = true;
  }
  if (!changed) return;
  if (state === 'generating') deckJob.current = list[0].idx;
  else if (deckJob.current === list[0].idx) deckJob.current = null;
  deckEmit();
}
function deckTiming(key, audioS, ms) {
  if (!deckItemsFor(key)) return;
  deckJob.genAudioS += audioS;
  deckJob.genMs += ms;
}

function deckSnapshot(full) {
  const j = deckJob;
  if (!j) return null;
  const counts = { cached: 0, done: 0, queued: 0, generating: 0, error: 0, cancelled: 0 };
  const slides = new Map();
  let remainingEst = 0;
  for (const it of j.items) {
    counts[it.state]++;
    const ready = it.state === 'cached' || it.state === 'done';
    if (!ready) remainingEst += it.est;
    let s = slides.get(it.slide);
    if (!s) slides.set(it.slide, (s = { slide: it.slide, total: 0, ready: 0, generating: false, error: false }));
    s.total++;
    if (ready) s.ready++;
    if (it.state === 'generating') s.generating = true;
    if (it.state === 'error') s.error = true;
  }
  const cur = j.current != null ? j.items[j.current] : null;
  const snap = {
    deck: j.deck, status: j.status, startedAt: j.startedAt, finishedAt: j.finishedAt || null,
    total: j.items.length, ready: counts.cached + counts.done, counts, cachedAtStart: j.cachedAtStart,
    genAudioS: j.genAudioS, genMs: j.genMs, remainingEstSeconds: remainingEst,
    current: cur ? { slide: cur.slide, text: cur.text } : null,
    slides: [...slides.values()], lastError: j.lastError || null
  };
  if (full) snap.items = j.items.map(({ key, slide, text, lang, voice, state, durationMs }) => ({ key, slide, text, lang, voice, dtype: j.dtype, state, durationMs }));
  return snap;
}

/** Broadcast the job's state, at most ~4 times a second unless `now`. */
function deckEmit(now = false) {
  if (!deckJob) return;
  const send = () => {
    deckTimer = null;
    deckLastEmit = Date.now();
    chrome.runtime.sendMessage({ p4u: true, type: 'deck-job', job: deckSnapshot(false) }).catch(() => {});
  };
  if (now) { clearTimeout(deckTimer); send(); return; }
  if (deckTimer) return;
  deckTimer = setTimeout(send, Math.max(0, 250 - (Date.now() - deckLastEmit)));
}

function deckFinishIfIdle() {
  const j = deckJob;
  if (!j || j.status !== 'running') return;
  if (j.items.some((it) => it.state === 'queued' || it.state === 'generating')) return;
  j.status = j.items.some((it) => it.state === 'error') ? 'error' : 'done';
  j.finishedAt = Date.now();
  j.current = null;
  deckEmit(true);
}

/**
 * deckStart({ deck: { id, title, url }, items: [{ slide, text, lang, voice }], dryRun })
 * dryRun → counts and estimates. Otherwise queues every uncached sentence at low priority.
 */
async function deckStart(m) {
  const deck = m.deck || {};
  const items = (m.items || []).filter((i) => LANG_BY_ID[i.lang] && i.text).map((it, idx) => ({
    idx, slide: it.slide ?? null, text: it.text, lang: it.lang, voice: it.voice, est: estSeconds(it.text), state: 'queued', durationMs: 0
  }));
  for (const it of items) {
    it.key = await cacheKey({ dtype: config.dtype, voice: it.voice, lang: it.lang, text: it.text });
    if (await cache.has(it.key)) it.state = 'cached';
  }
  const todo = items.filter((it) => it.state === 'queued');
  const estAll = items.reduce((n, it) => n + it.est, 0);
  if (m.dryRun) {
    return {
      total: items.length, cached: items.length - todo.length, toGenerate: todo.length,
      slides: new Set(items.map((it) => it.slide)).size,
      estSeconds: Math.round(estAll), estTodoSeconds: Math.round(todo.reduce((n, it) => n + it.est, 0)),
      estBytes: Math.round(estAll * BYTES_PER_SECOND), cacheMaxBytes: cache.maxBytes,
      running: deckJob && deckJob.status === 'running' ? deckSnapshot(false) : null
    };
  }
  if (deckJob && deckJob.status === 'running') {
    if (deckJob.deck.id === deck.id) return deckSnapshot(true);
    deckJob.status = 'cancelled';
    dropLowPriority();
  }
  const byKey = new Map();
  for (const it of items) byKey.set(it.key, [...(byKey.get(it.key) || []), it]);
  const job = deckJob = {
    deck, dtype: config.dtype, items, byKey, status: 'running', startedAt: Date.now(), finishedAt: null,
    cachedAtStart: items.length - todo.length, genAudioS: 0, genMs: 0, current: null
  };
  const seen = new Set();
  for (const it of todo) {
    if (seen.has(it.key)) continue;
    seen.add(it.key);
    getAudio({ text: it.text, lang: it.lang, voice: it.voice }, 'low').then((entry) => {
      if (deckJob !== job) return;
      deckMark(it.key, 'done', entry ? entry.durationMs : 0);
      deckFinishIfIdle();
    }, (e) => {
      if (deckJob !== job) return;
      if (job.status === 'running') { job.lastError = e.message; deckMark(it.key, 'error'); }
      deckFinishIfIdle();
    });
  }
  deckEmit(true);
  deckFinishIfIdle();
  return deckSnapshot(true);
}

/* ---------------- message handling ---------------- */
const ops = {
  async speak(m) {
    if (run) { demoteRun(run); stopRun(run, 'cancelled'); }
    const r = { runId: m.runId, tabId: m.tabId, segments: m.segments || [], lang: m.lang, voice: m.voice, rate: m.rate || 1, volume: m.volume ?? 1, idx: 0, done: false, paused: false };
    if (!LANG_BY_ID[r.lang]) throw new Error('unsupported language ' + r.lang);
    run = r;
    playNext(r);
    return { started: true };
  },
  stop(m) { if (run && (!m.runId || run.runId === m.runId)) stopRun(run, 'cancelled'); return true; },
  pause(m) {
    const r = run;
    if (!r || r.paused || (m.runId && r.runId !== m.runId)) return false;
    r.paused = true;
    if (r.timer && r.segments[r.idx] && r.segments[r.idx].type === 'pause') {
      clearTimeout(r.timer);
      r.pauseLeft = Math.max(0, (r.pauseLeft ?? 0) - (performance.now() - r.pauseStart));
    }
    if (r.audio) r.audio.pause();
    return true;
  },
  resume(m) {
    const r = run;
    if (!r || !r.paused || (m.runId && r.runId !== m.runId)) return false;
    r.paused = false;
    const seg = r.segments[r.idx];
    if (seg && seg.type === 'speech' && r.audio && r.audio.src && !r.audio.ended && r.audio.currentTime > 0) r.audio.play().catch(() => {});
    else playNext(r);
    return true;
  },
  update(m) {
    if (!run) return false;
    if (m.rate) { run.rate = m.rate; if (run.audio) run.audio.playbackRate = m.rate; }
    if (m.volume != null) { run.volume = m.volume; if (run.audio) run.audio.volume = m.volume; }
    return true;
  },
  async prefetch(m) {
    const priority = m.priority || 'low';
    const items = (m.items || []).filter((i) => LANG_BY_ID[i.lang] && i.text);
    let cached = 0;
    for (const it of items) if (await cache.has(await cacheKey({ dtype: config.dtype, voice: it.voice, lang: it.lang, text: it.text }))) cached++;
    if (m.dryRun) return { total: items.length, cached };
    for (const it of items) getAudio(it, priority).catch(() => {});
    return { total: items.length, cached };
  },
  cancelPrefetch() { dropLowPriority(); return true; },
  deckStart,
  deckStatus() { return deckSnapshot(true); },
  deckCancel() {
    if (!deckJob || deckJob.status !== 'running') return deckSnapshot(true);
    deckJob.status = 'cancelled';
    deckJob.finishedAt = Date.now();
    for (const it of deckJob.items) if (it.state === 'queued') it.state = 'cancelled';
    dropLowPriority();
    deckEmit(true);
    return deckSnapshot(true);
  },
  async sample(m) {
    if (run) stopRun(run, 'cancelled');
    const entry = await getAudio({ text: m.text, lang: m.lang, voice: m.voice }, 'high');
    const a = new Audio(URL.createObjectURL(entry.blob));
    a.playbackRate = m.rate || 1;
    await a.play();
    return { durationMs: entry.durationMs };
  },
  async status() {
    return { packs: await packStatus(), cache: await cache.stats(), stats, device: deviceInfo, estimate: await storageEstimate(), loaded: !!loadedKey };
  },
  async packsStatus() { return packStatus(); },
  async packsInstall(m) {
    if (installing) throw new Error('Another download is running');
    installing = new AbortController();
    const tag = m.tag || 'install';
    try {
      await install(m.request, {
        mirror: config.mirror, signal: installing.signal,
        onProgress: (p) => chrome.runtime.sendMessage({ p4u: true, type: 'packs-progress', tag, ...p }).catch(() => {})
      });
      return { ok: true, packs: await packStatus() };
    } finally {
      installing = null;
    }
  },
  packsCancel() { if (installing) installing.abort(); return true; },
  async packsRemove(m) {
    await remove(m.request);
    if (m.request.core) { killWorker(); loadedKey = null; }
    return packStatus();
  },
  async cacheClear() { await cache.clear(); return cache.stats(); },
  async warmup() { await ensureLoaded(); return deviceInfo; },
  async phonemize(m) { return rpc('phonemize', { text: m.text, lang: m.lang }); }
};
let installing = null;

chrome.runtime.onMessage.addListener((m, _sender, sendResponse) => {
  if (!m || m.target !== 'offscreen') return;
  if (m.config) {
    const prev = { ...config };
    config = Object.assign(config, m.config);
    cache.maxBytes = (config.cacheMaxMB || 500) * 1024 * 1024;
    if (loadedKey && engineKey(prev) !== engineKey(config)) loadedKey = null;
  }
  const fn = ops[m.op];
  if (!fn) { sendResponse({ ok: false, error: 'unknown op ' + m.op }); return; }
  Promise.resolve().then(() => fn(m)).then(
    (result) => sendResponse({ ok: true, result }),
    (err) => sendResponse({ ok: false, error: String(err && err.message || err) })
  );
  return true;
});
