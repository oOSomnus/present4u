// Present4U options page: voice engine, Kokoro model + language packs, audio cache.
import { LANGS, MODELS, voiceInfo, VOICE_BYTES } from '../kokoro/catalog.js';
import { AudioCache } from '../kokoro/cache.js';
import { importBundle, importSummary, EXTENSION } from '../kokoro/bundle.js';
import * as folder from '../kokoro/folder.js';

const S = globalThis.__present4u.settings;
const KEY = 'settings';
const $ = (s) => document.querySelector(s);
const mb = (b) => (b / 1e6 >= 100 ? Math.round(b / 1e6) : (b / 1e6).toFixed(1)) + ' MB';

let settings = S.mergeSettings({});
let packs = { core: [], langs: {}, partial: {} };
let status = null;
const selected = {}; // langId → Set(voiceIds) ticked in the UI
let busy = false;

/* ---------------- messaging ---------------- */
function engine(op, extra = {}) {
  return chrome.runtime.sendMessage({ p4u: true, type: 'tts', op, ...extra }).then((r) => {
    if (!r || !r.ok) throw new Error((r && r.error) || 'Engine did not respond');
    return r.result;
  });
}

async function loadSettings() {
  const v = await chrome.storage.sync.get(KEY);
  settings = S.mergeSettings(v[KEY] || {});
}
async function saveSettings(patch) {
  settings = S.mergeSettings(patch, settings);
  const v = await chrome.storage.sync.get(KEY);
  const stored = Object.assign({}, v[KEY] || {}, patch);
  if (patch.kokoroVoices) stored.kokoroVoices = settings.kokoroVoices;
  await chrome.storage.sync.set({ [KEY]: stored });
}

async function refresh() {
  try {
    status = await engine('status');
    packs = status.packs;
  } catch (e) {
    console.warn(e);
  }
  render();
}

/* ---------------- rendering ---------------- */
function render() {
  // engine
  for (const r of document.querySelectorAll('input[name=engine]')) r.checked = r.value === settings.engine;
  const installedLangs = Object.keys(packs.langs || {});
  const coreOk = (packs.core || []).length > 0;
  $('#summary').textContent = settings.engine === 'kokoro'
    ? (coreOk ? `Kokoro is on · ${installedLangs.length ? installedLangs.map((id) => LANGS.find((l) => l.id === id).native).join(', ') : 'no languages installed yet'}` : 'Kokoro is selected but the model is not installed yet.')
    : 'Using Chrome voices.';

  // models
  const mg = $('#models');
  mg.replaceChildren(...Object.entries(MODELS).map(([id, m]) => {
    const inst = packs.core.includes(id);
    const el = document.createElement('div');
    el.className = 'model' + (settings.kokoroQuality === id ? ' selected' : '');
    el.innerHTML = `<div class="top"><label class="check"><input type="radio" name="quality" value="${id}"> <strong></strong></label><span class="badge"></span></div><div class="muted"></div><div class="row-buttons"></div>`;
    el.querySelector('strong').textContent = m.label;
    el.querySelector('.muted').textContent = m.hint;
    el.querySelector('input').checked = settings.kokoroQuality === id;
    const badge = el.querySelector('.badge');
    badge.textContent = inst ? 'Installed' : mb(m.bytes);
    badge.classList.toggle('ok', inst);
    const btn = document.createElement('button');
    if (inst) { btn.textContent = 'Remove'; btn.className = 'danger small'; btn.onclick = () => removeCore(id); }
    else { btn.textContent = 'Download'; btn.className = 'small'; btn.onclick = () => installCore(id); }
    btn.disabled = busy;
    el.querySelector('.row-buttons').append(btn);
    return el;
  }));
  $('#model-badge').textContent = coreOk ? 'Ready' : 'Not installed';
  $('#model-badge').classList.toggle('ok', coreOk);
  $('#device').value = settings.kokoroDevice;
  renderThreads();
  $('#gpu-info').textContent = engineDiagnostics(status && status.device);

  // languages
  const list = $('#langs');
  const open = new Set([...list.querySelectorAll('details[open]')].map((d) => d.dataset.lang));
  list.replaceChildren(...LANGS.map((l) => renderLang(l, open.has(l.id))));

  // cache
  const c = status && status.cache;
  const st = status && status.stats;
  const speed = recentSpeed(st);
  $('#cache-stats').innerHTML = '';
  const stat = (v, k) => { const d = document.createElement('div'); d.className = 'stat'; d.innerHTML = '<div class="v"></div><div class="k"></div>'; d.firstChild.textContent = v; d.lastChild.textContent = k; return d; };
  $('#cache-stats').append(
    stat(c ? mb(c.bytes) : '—', `used of ${mb((settings.cacheMaxMB || 500) * 1e6)}`),
    stat(c ? String(c.count) : '—', 'sentences cached'),
    stat(st ? String(st.hits) : '—', `cache hits · ${st ? st.misses : 0} generated`),
    stat(speed ? speed.toFixed(2) + '×' : '—', 'generation speed (×real time, recent)')
  );
  $('#cacheMax').value = settings.cacheMaxMB;
  $('#cacheMaxOut').textContent = settings.cacheMaxMB >= 1000 ? (settings.cacheMaxMB / 1000).toFixed(1) + ' GB' : settings.cacheMaxMB + ' MB';
  $('#prefetchNext').checked = settings.prefetchNext;
}

/** Speed over the last syntheses with the current engine settings; lifetime average as a fallback. */
function recentSpeed(st) {
  if (!st) return null;
  const r = Array.isArray(st.recent) ? st.recent : [];
  const ms = r.reduce((a, x) => a + x.ms, 0);
  if (r.length && ms > 0) return r.reduce((a, x) => a + x.s, 0) / (ms / 1000);
  return st.synthMs > 0 ? st.secondsGenerated / (st.synthMs / 1000) : null;
}

// Mirrors the engine's automatic choice (kokoro/engine.worker.js resolveThreads).
const CORES = navigator.hardwareConcurrency || 4;
const AUTO_THREADS = Math.max(1, Math.min(4, CORES - 2));
function renderThreads() {
  const sel = $('#threads');
  if (!sel.options.length) {
    const opt = (v, t) => { const o = document.createElement('option'); o.value = String(v); o.textContent = t; return o; };
    sel.append(opt(0, `Automatic (${AUTO_THREADS})`));
    for (let n = 1; n <= CORES; n++) sel.append(opt(n, String(n)));
  }
  sel.value = String(Math.min(settings.kokoroThreads, CORES));
}

function engineDiagnostics(d) {
  if (!d) return 'Generate some audio to see how Kokoro runs on this computer.';
  const parts = [d.device === 'webgpu' ? 'Last run: GPU (WebGPU)' : `Last run: CPU · ${d.threads || 1} thread${d.threads === 1 ? '' : 's'}`];
  if (d.device !== 'webgpu' && d.isolated === false) parts.push('Multi-threading is unavailable in this browser, so Kokoro uses a single CPU thread.');
  if (d.gpu === false) parts.push('Chrome found no usable GPU (see chrome://gpu). Chrome running inside WSL or a VM usually has none.');
  else if (d.gpu && d.device !== 'webgpu') parts.push(settings.kokoroQuality === 'fp32' ? 'A GPU is available: set "Run on" to Automatic or GPU.' : 'A GPU is available: the High quality model can use it and is usually much faster there.');
  return parts.join(' ');
}

function renderLang(l, isOpen) {
  const installed = new Set(packs.langs[l.id] || []);
  if (!selected[l.id]) selected[l.id] = new Set(installed.size ? installed : l.defaults);
  const sel = selected[l.id];
  const d = document.createElement('details');
  d.className = 'lang';
  d.dataset.lang = l.id;
  d.open = isOpen;
  const toAdd = [...sel].filter((v) => !installed.has(v));
  const needExtras = l.extras && !installed.size;
  d.innerHTML = `<summary><span class="name"></span><span class="native"></span><span class="spacer"></span><span class="badge"></span></summary>
    <div class="body"><div class="voices"></div><div class="extras"></div><div class="row-buttons"></div></div>`;
  d.querySelector('.name').textContent = l.label;
  d.querySelector('.native').textContent = l.native !== l.label ? l.native : '';
  const badge = d.querySelector('.badge');
  badge.textContent = installed.size ? `${installed.size} voice${installed.size > 1 ? 's' : ''} installed` : 'Not installed';
  badge.classList.toggle('ok', installed.size > 0);

  const vbox = d.querySelector('.voices');
  for (const id of l.voices) {
    const info = voiceInfo(id);
    const row = document.createElement('label');
    row.className = 'voice';
    row.innerHTML = `<input type="checkbox"><span class="vn"></span><span class="grade"></span>`;
    const cb = row.querySelector('input');
    cb.checked = sel.has(id);
    cb.onchange = () => { cb.checked ? sel.add(id) : sel.delete(id); render(); };
    row.querySelector('.vn').textContent = `${info.name} ${info.gender === 'female' ? '♀' : '♂'}`;
    row.querySelector('.grade').textContent = info.grade ? `grade ${info.grade}` : '';
    if (installed.has(id)) {
      const ok = document.createElement('span'); ok.className = 'installed'; ok.textContent = '✓';
      row.append(ok);
      if ((packs.core || []).length) {
        const play = document.createElement('button');
        play.className = 'play'; play.title = 'Play a sample'; play.textContent = '▶';
        play.onclick = (e) => { e.preventDefault(); sample(l, id, play); };
        row.append(play);
      }
    }
    vbox.append(row);
  }
  d.querySelector('.extras').textContent = l.extras
    ? `Also downloads the ${l.extras.label} (${mb(l.extras.bytes)}), needed to read kanji.`
    : '';

  const buttons = d.querySelector('.row-buttons');
  const dl = document.createElement('button');
  const bytes = toAdd.length * VOICE_BYTES + (needExtras ? l.extras.bytes : 0);
  dl.textContent = toAdd.length ? `Download ${toAdd.length} voice${toAdd.length > 1 ? 's' : ''} (${mb(bytes)})` : 'Selected voices installed';
  dl.disabled = busy || !toAdd.length;
  dl.onclick = () => installLang(l.id, toAdd);
  buttons.append(dl);
  const toRemove = [...installed].filter((v) => !sel.has(v));
  if (toRemove.length && toRemove.length < installed.size) {
    const rm = document.createElement('button');
    rm.className = 'secondary'; rm.textContent = `Remove ${toRemove.length} unticked voice${toRemove.length > 1 ? 's' : ''}`;
    rm.disabled = busy;
    rm.onclick = () => removeLang(l.id, toRemove);
    buttons.append(rm);
  }
  if (installed.size) {
    const rmAll = document.createElement('button');
    rmAll.className = 'danger'; rmAll.textContent = 'Remove language';
    rmAll.disabled = busy;
    rmAll.onclick = () => removeLang(l.id, null);
    buttons.append(rmAll);
  }
  return d;
}

/* ---------------- actions ---------------- */
async function withProgress(label, fn) {
  busy = true;
  render();
  $('#progress').hidden = false;
  $('#progress-text').textContent = label + '…';
  $('#progress-fill').style.width = '0%';
  try {
    return await fn();
  } catch (e) {
    if (!/cancel/i.test(e.message)) alert(e.message);
  } finally {
    busy = false;
    $('#progress').hidden = true;
    await refresh();
  }
}

chrome.runtime.onMessage.addListener((m) => {
  if (!m || m.p4u !== true || m.type !== 'packs-progress') return;
  const pct = m.total ? Math.round((m.loaded / m.total) * 100) : 0;
  $('#progress-fill').style.width = pct + '%';
  $('#progress-text').textContent = `Downloading${m.file ? ' ' + m.file : ''} · ${mb(m.loaded)} of ${mb(m.total)} (${pct}%)`;
});
$('#cancel-download').onclick = () => engine('packsCancel');

async function installCore(id) {
  const firstCore = !(packs.core || []).length;
  await withProgress('Downloading the Kokoro model', async () => {
    await engine('packsInstall', { request: { core: id }, tag: 'core' });
    if (firstCore) await saveSettings({ engine: 'kokoro', kokoroQuality: id });
    else if (settings.kokoroQuality !== id && !packs.core.includes(settings.kokoroQuality)) await saveSettings({ kokoroQuality: id });
  });
}
async function removeCore(id) {
  if (!confirm('Remove this Kokoro model? Languages stay installed.')) return;
  await withProgress('Removing', () => engine('packsRemove', { request: { core: id } }));
}
async function installLang(id, voices) {
  const needCore = !(packs.core || []).length;
  const request = { langs: { [id]: voices } };
  if (needCore) request.core = settings.kokoroQuality;
  await withProgress(needCore ? 'Downloading the model and voices' : 'Downloading voices', async () => {
    await engine('packsInstall', { request, tag: 'lang' });
    const patch = {};
    if (needCore) patch.engine = 'kokoro';
    if (!settings.kokoroVoices[id]) patch.kokoroVoices = { [id]: voices[0] };
    if (Object.keys(patch).length) await saveSettings(patch);
  });
}
async function removeLang(id, voices) {
  await withProgress('Removing', () => engine('packsRemove', { request: voices ? { lang: id, voices } : { lang: id } }));
  if (!voices) delete selected[id];
}
async function sample(l, voice, btn) {
  btn.textContent = '…';
  try { await engine('sample', { lang: l.id, voice, text: l.sample }); }
  catch (e) { alert(e.message); }
  finally { btn.textContent = '▶'; }
}

document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.name === 'engine') { await saveSettings({ engine: t.value }); render(); }
  else if (t.name === 'quality') { await saveSettings({ kokoroQuality: t.value }); render(); }
  else if (t.id === 'device') await saveSettings({ kokoroDevice: t.value });
  else if (t.id === 'threads') await saveSettings({ kokoroThreads: Number(t.value) });
  else if (t.id === 'cacheMax') { await saveSettings({ cacheMaxMB: Number(t.value) }); render(); }
  else if (t.id === 'prefetchNext') await saveSettings({ prefetchNext: t.checked });
});
$('#cacheMax').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  $('#cacheMaxOut').textContent = v >= 1000 ? (v / 1000).toFixed(1) + ' GB' : v + ' MB';
});
$('#clear-cache').onclick = async () => {
  if (!confirm('Delete all cached Kokoro audio? It will be regenerated when needed.')) return;
  await engine('cacheClear');
  refresh();
};

/* ---------------- deck audio files ---------------- */
let audioDir = null;
function renderFolder() {
  $('#folder-info').textContent = audioDir ? `Saving to the folder “${audioDir.name}”.` : 'No folder chosen yet.';
  $('#choose-folder').textContent = audioDir ? 'Change folder…' : 'Choose folder…';
}
$('#choose-folder').onclick = async () => {
  try { audioDir = await folder.chooseFolder(); renderFolder(); } catch (e) { if (e.name !== 'AbortError') alert(e.message); }
};
$('#import-audio').onclick = async () => {
  const out = $('#import-result');
  try {
    const [fh] = await window.showOpenFilePicker({
      id: 'present4u-audio', startIn: audioDir || 'documents',
      types: [{ description: 'Present4U deck audio', accept: { 'application/octet-stream': [EXTENSION] } }]
    });
    const cache = new AudioCache();
    cache.maxBytes = (settings.cacheMaxMB || 500) * 1024 * 1024;
    const r = await importBundle(cache, await fh.getFile());
    out.textContent = importSummary(r) + (r.manifest.deck && r.manifest.deck.title ? ` Deck: “${r.manifest.deck.title}”.` : '');
    out.hidden = false;
    refresh();
  } catch (e) {
    if (e.name === 'AbortError') return;
    out.textContent = e.message;
    out.hidden = false;
  }
};

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes[KEY]) { settings = S.mergeSettings(changes[KEY].newValue || {}); render(); }
});

(async function init() {
  await loadSettings();
  render();
  audioDir = await folder.getFolder().catch(() => null);
  renderFolder();
  // WebGPU hint
  try {
    const ok = !!(navigator.gpu && (await navigator.gpu.requestAdapter()));
    $('#gpu-info').textContent = ok ? 'WebGPU is available on this computer.' : 'No WebGPU – Kokoro will run on the CPU (slower; pre-generate decks before presenting).';
  } catch (_) { /* ignore */ }
  await refresh();
  if (location.hash === '#kokoro') document.querySelector('#langs').scrollIntoView();
})();
