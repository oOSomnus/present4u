// Deck audio window: shows whole-deck Kokoro generation live, saves the result as one
// .p4uaudio file in a folder chosen once, and imports such files back into the audio cache.
// The generation job itself lives in the offscreen engine, so closing this window (or the
// popup) never stops it; reopening shows the same job again.
import { AudioCache } from '../kokoro/cache.js';
import { encodeBundle, importBundle, importSummary, deckId, bundleName, EXTENSION } from '../kokoro/bundle.js';
import * as folder from '../kokoro/folder.js';

const $ = (s) => document.querySelector(s);
const tabId = Number(new URLSearchParams(location.search).get('tab')) || null;

let cache = null;
let deck = null;       // { id, title, url, titles }
let planItems = null;  // [{ slide, text, lang, voice }]
let job = null;        // latest job snapshot for this deck
let dir = null;        // folder handle
let savedFor = null;   // finishedAt of the job whose file was written
let saveMode = null;   // 'choose' | 'permit' | 'again'

/* ---------------- helpers ---------------- */

function engine(op, args = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ p4u: true, type: 'tts', op, ...args }, (res) => {
      const err = chrome.runtime.lastError;
      if (err) return reject(new Error(err.message));
      if (!res || !res.ok) return reject(new Error((res && res.error) || 'No response from the engine'));
      resolve(res.result);
    });
  });
}

function fmtDur(s) {
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}
const fmtMB = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(0.1, b / 1e6).toFixed(1) + ' MB');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Recent generation speed on this computer (× real time), from the engine's shared stats. */
function recentSpeed() {
  try {
    const recent = (JSON.parse(localStorage.getItem('present4u.ttsStats') || '{}').recent) || [];
    const ms = recent.reduce((a, x) => a + x.ms, 0);
    if (recent.length >= 3 && ms > 0) return recent.reduce((a, x) => a + x.s, 0) / (ms / 1000);
  } catch (_) { /* no stats yet */ }
  return null;
}

function showError(msg) {
  $('#error').textContent = msg || '';
  $('#error').hidden = !msg;
}

/** Run a click handler; picker cancellations are silent, anything else is shown. */
const guard = (fn) => async (...a) => {
  try { showError(''); await fn(...a); } catch (e) {
    if (e && e.name === 'AbortError') return;
    showError(String(e && e.message || e));
  }
};

/* ---------------- the deck and its plan ---------------- */

function requestPlan() {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { done(); reject(new Error('The deck did not answer. Reload the deck tab and try again.')); }, 20000);
    const onMsg = (m, sender) => {
      if (!m || m.p4u !== true || m.type !== 'deck-plan' || !sender.tab || sender.tab.id !== tabId) return;
      done();
      resolve(m.plan || {});
    };
    const done = () => { clearTimeout(timer); chrome.runtime.onMessage.removeListener(onMsg); };
    chrome.runtime.onMessage.addListener(onMsg);
    chrome.tabs.sendMessage(tabId, { p4u: true, type: 'command', name: 'deck-plan' }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.detected) { done(); reject(new Error('No reveal.js deck was found on that tab. Reload it and open this window again from the Present4U popup.')); }
    });
  });
}

async function loadPlan() {
  const plan = await requestPlan();
  if (plan.error) throw new Error(plan.error);
  deck = { ...plan.deck, id: await deckId(plan.deck.url), titles: plan.titles || {} };
  planItems = plan.items;
  renderHeader();
}

function renderHeader() {
  $('#deck-title').textContent = deck ? deck.title : 'Deck audio';
  document.title = `${deck ? deck.title + ' · ' : ''}Deck audio – Present4U`;
  const n = job ? job.total : planItems ? planItems.length : 0;
  $('#deck-sub').textContent = n ? `${plural(n, 'sentence')} read by Kokoro` : '';
}

async function showPlan() {
  const d = await engine('deckStart', { deck, items: planItems, dryRun: true });
  $('#plan').hidden = false;
  $('#job').hidden = true;
  const stat = (v, l) => { const el = document.createElement('div'); el.className = 'stat'; el.innerHTML = '<b></b><span></span>'; el.firstChild.textContent = v; el.lastChild.textContent = l; return el; };
  $('#plan-stats').replaceChildren(stat(d.slides, 'slides'), stat(d.total, 'sentences'), stat(d.cached, 'cached'), stat(d.toGenerate, 'to generate'));
  const speed = recentSpeed();
  let est = `About ${fmtDur(d.estSeconds)} of speech.`;
  if (d.toGenerate && speed) est += ` Generating the rest takes about ${fmtDur(d.estTodoSeconds / speed)} on this computer (${speed.toFixed(1)}× real time).`;
  else if (d.toGenerate) est += ' It runs in the background; you can close this window and reopen it from the popup.';
  $('#plan-estimate').textContent = est;
  const warn = d.estBytes > 0.8 * d.cacheMaxBytes;
  $('#plan-warn').hidden = !warn;
  if (warn) $('#plan-warn').textContent = `This deck needs about ${fmtMB(d.estBytes)} of audio, close to the ${fmtMB(d.cacheMaxBytes)} cache limit. Raise the limit in settings first, or early sentences may be dropped before the file is saved.`;
  $('#start').textContent = d.toGenerate ? `Generate ${plural(d.toGenerate, 'sentence')}` : 'Save audio file';
  $('#start').disabled = false;
  await offerRestore(d);
}

/* ---------------- the job ---------------- */

function renderJob(snap) {
  job = snap;
  $('#plan').hidden = true;
  $('#job').hidden = false;
  const running = snap.status === 'running';
  document.body.classList.toggle('done', snap.status === 'done');
  $('#bar').style.width = (snap.total ? (100 * snap.ready) / snap.total : 100) + '%';
  const label = { running: 'Generating', done: 'Done', cancelled: 'Stopped', error: 'Finished with errors' }[snap.status] || snap.status;
  $('#job-count').textContent = `${label} · ${snap.ready}/${snap.total}`;
  const speed = snap.genMs > 2000 ? snap.genAudioS / (snap.genMs / 1000) : recentSpeed();
  const parts = [];
  if (speed) parts.push(`${speed.toFixed(1)}× real time`);
  if (running && speed && snap.remainingEstSeconds) parts.push(`about ${fmtDur(snap.remainingEstSeconds / speed)} left`);
  if (!running && snap.finishedAt) parts.push(`took ${fmtDur((snap.finishedAt - snap.startedAt) / 1000)}`);
  $('#job-rate').textContent = parts.join(' · ');
  $('#current').hidden = !(running && snap.current);
  if (snap.current) {
    $('#current-slide').textContent = `Slide ${snap.current.slide}:`;
    $('#current-text').textContent = snap.current.text;
  }
  $('#cancel').hidden = !running;
  $('#resume').hidden = running;
  $('#resume').textContent = snap.status === 'done' ? 'Check deck for changes' : 'Continue generating';
  if (snap.lastError && snap.status !== 'running') showError(`Some sentences failed: ${snap.lastError}`);

  const titles = (deck && deck.titles) || (snap.deck && snap.deck.titles) || {};
  $('#slides').replaceChildren(...snap.slides.map((s) => {
    const li = document.createElement('li');
    const ready = s.ready === s.total;
    li.className = ready ? 'ready' : s.error ? 'error' : s.generating ? 'active' : '';
    const cells = [ready ? '✓' : s.error ? '!' : s.generating ? '◐' : '·', `Slide ${s.slide}`, titles[s.slide] || '', `${s.ready}/${s.total}`];
    ['icon', 'num', 'title', 'count'].forEach((c, i) => { const sp = document.createElement('span'); sp.className = c; sp.textContent = cells[i]; li.append(sp); });
    return li;
  }));
  const active = $('#slides li.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
  renderHeader();
  renderSave();
  if (snap.status === 'done' && savedFor !== snap.finishedAt) autoSave(snap).catch((e) => showError(String(e.message || e)));
}

async function start() {
  if (!planItems) await loadPlan();
  $('#start').disabled = true;
  savedFor = null;
  renderJob(await engine('deckStart', { deck, items: planItems }));
}

chrome.runtime.onMessage.addListener((m) => {
  if (!m || m.p4u !== true || m.type !== 'deck-job' || !m.job || !deck) return;
  if (m.job.deck && m.job.deck.id === deck.id) renderJob(m.job);
  else if (job && job.status === 'running') showError(`Generation for another deck (“${m.job.deck.title}”) replaced this one.`);
});

/* ---------------- saving ---------------- */

async function buildBundle() {
  const full = await engine('deckStatus');
  if (!full || !full.deck || full.deck.id !== deck.id) throw new Error('Nothing generated for this deck yet.');
  const entries = [];
  const seen = new Set();
  let missing = 0;
  for (const it of full.items) {
    if (seen.has(it.key)) continue;
    seen.add(it.key);
    const hit = it.state === 'cached' || it.state === 'done' ? await cache.peek(it.key) : null;
    if (!hit) { missing++; continue; }
    entries.push({ key: it.key, dtype: it.dtype, voice: it.voice, lang: it.lang, text: it.text, slide: it.slide, durationMs: hit.durationMs, blob: hit.blob });
  }
  return { blob: encodeBundle({ deck: { title: deck.title, url: deck.url } }, entries), count: entries.length, missing };
}

async function saveNow() {
  const { blob, count, missing } = await buildBundle();
  if (!count) throw new Error('Nothing to save: this deck\'s audio is no longer in the cache. Generate it again first.');
  const name = bundleName(deck.title, deck.id);
  await folder.writeFile(dir, name, blob);
  savedFor = job && job.finishedAt;
  saveMode = 'again';
  let msg = `Saved “${name}” (${plural(count, 'sentence')}, ${fmtMB(blob.size)}) to the folder “${dir.name}”.`;
  if (missing) msg += ` ${plural(missing, 'sentence')} had dropped out of the cache and are not in the file; generate again to include them.`;
  $('#file-status').textContent = msg;
  renderSave();
}

/** After a finished job: write the file if the folder is usable, otherwise ask for one click. */
async function autoSave(snap) {
  savedFor = snap.finishedAt;
  if (!dir) { saveMode = 'choose'; $('#file-status').textContent = 'Choose a folder once; every finished deck is then saved there automatically.'; return renderSave(); }
  if ((await folder.ensurePermission(dir, false)) !== 'granted') {
    saveMode = 'permit';
    $('#file-status').textContent = `Chrome needs your OK to write to “${dir.name}” again.`;
    return renderSave();
  }
  // Reopened after the job finished: don't rewrite a file that is already up to date.
  const existing = await folder.findFile(dir, bundleName(deck.title, deck.id));
  if (existing && existing.lastModified >= snap.finishedAt) {
    saveMode = 'again';
    $('#file-status').textContent = `Saved as “${existing.name}” (${fmtMB(existing.size)}) in “${dir.name}”.`;
    return renderSave();
  }
  await saveNow();
}

function renderSave() {
  const btn = $('#save');
  const canSave = job && job.status !== 'running' && job.ready > 0;
  btn.hidden = !canSave;
  if (canSave) {
    const mode = !dir ? 'choose' : saveMode || 'again';
    btn.textContent = mode === 'choose' ? 'Choose folder & save' : mode === 'permit' ? `Save to “${dir.name}”` : job.status === 'done' ? 'Save again' : 'Save what is ready';
  }
  $('#folder').textContent = dir ? `Folder: “${dir.name}” · change…` : 'Choose folder…';
}

$('#save').addEventListener('click', guard(async () => {
  if (!dir) dir = await folder.chooseFolder();
  else if ((await folder.ensurePermission(dir, true)) !== 'granted') throw new Error(`No permission to write to “${dir.name}”.`);
  await saveNow();
}));

$('#folder').addEventListener('click', guard(async () => {
  dir = await folder.chooseFolder();
  saveMode = 'again';
  renderSave();
  if (job && job.status === 'done') await saveNow();
  else if (planItems && !job) await showPlan();
}));

/* ---------------- importing ---------------- */

async function importBlob(blob) {
  const r = await importBundle(cache, blob);
  let msg = importSummary(r);
  if (r.manifest.deck && r.manifest.deck.title && deck && r.manifest.deck.url !== deck.url) msg += ` The file is from “${r.manifest.deck.title}”.`;
  if (r.bytes > cache.maxBytes) msg += ` It is larger than the cache limit (${fmtMB(cache.maxBytes)}), so some audio was dropped again; raise the limit in settings.`;
  $('#file-status').textContent = msg;
}

$('#import').addEventListener('click', guard(async () => {
  const [fh] = await window.showOpenFilePicker({
    id: 'present4u-audio', startIn: dir || 'documents',
    types: [{ description: 'Present4U deck audio', accept: { 'application/octet-stream': [EXTENSION] } }]
  });
  await importBlob(await fh.getFile());
  if (planItems && (!job || job.status !== 'running')) await showPlan();
}));

/** Offer to restore from this deck's file in the saved folder before generating. */
async function offerRestore(d) {
  const row = $('#restore-row');
  row.hidden = true;
  if (!dir || !d.toGenerate) return;
  const name = bundleName(deck.title, deck.id);
  const btn = $('#restore');
  const perm = await folder.ensurePermission(dir, false);
  if (perm === 'granted') {
    const file = await folder.findFile(dir, name);
    if (!file) return;
    btn.textContent = `Restore from saved file (${fmtMB(file.size)})`;
    btn.onclick = guard(async () => { await importBlob(file); await showPlan(); });
  } else if (perm === 'prompt') {
    btn.textContent = `Look for a saved file in “${dir.name}”`;
    btn.onclick = guard(async () => {
      if ((await folder.ensurePermission(dir, true)) !== 'granted') return;
      const file = await folder.findFile(dir, name);
      if (!file) { $('#file-status').textContent = `No saved audio for this deck in “${dir.name}”.`; row.hidden = true; return; }
      await importBlob(file);
      await showPlan();
    });
  } else return;
  row.hidden = false;
}

/* ---------------- wiring ---------------- */

$('#start').addEventListener('click', guard(start));
$('#cancel').addEventListener('click', guard(async () => renderJob(await engine('deckCancel'))));
$('#resume').addEventListener('click', guard(async () => {
  if (job && job.status === 'done') { if (!planItems) await loadPlan(); job = null; return showPlan(); }
  await start();
}));

(async function init() {
  const { settings = {} } = await chrome.storage.sync.get('settings');
  cache = new AudioCache();
  cache.maxBytes = (settings.cacheMaxMB || 500) * 1024 * 1024;
  dir = await folder.getFolder().catch(() => null);
  renderSave();
  if (!tabId) { $('#deck-sub').textContent = ''; return showError('Open this window from the Present4U popup on a deck tab.'); }
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch (_) { $('#deck-sub').textContent = ''; return showError('The deck tab was closed.'); }
  const url = (tab.url || '').replace(/#.*$/, '');

  // A job for this deck (running or finished) is shown straight away, even before the page answers.
  const status = await engine('deckStatus').catch(() => null);
  if (status && status.deck && status.deck.url === url) {
    deck = status.deck;
    renderJob(status);
  }
  try {
    await loadPlan();
  } catch (e) {
    $('#deck-sub').textContent = '';
    if (!job) showError(e.message);
    return;
  }
  if (!job) await showPlan();
})().catch((e) => showError(String(e && e.message || e)));
