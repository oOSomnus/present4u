/* Present4U – popup / options page. */
'use strict';

const S = globalThis.__present4u.settings;
const L = globalThis.__present4u.lang;
const KEY = 'settings';
const $ = (s) => document.querySelector(s);

const EMBEDDED = new URLSearchParams(location.search).has('embedded');
if (EMBEDDED) document.body.classList.add('embedded');
else if (window.outerWidth > 500) { // opened as a tab (options page) rather than the toolbar popup
  document.body.classList.add('page');
}

let settings = S.mergeSettings({});
let tabId = null;
let deckLang = '';
let voices = [];

const SAMPLES = {
  en: 'Hello! This is how your presentation will sound.',
  zh: '你好！这就是你的演示文稿听起来的样子。',
  ja: 'こんにちは。プレゼンテーションはこのように聞こえます。',
  ko: '안녕하세요! 발표는 이렇게 들립니다.',
  es: '¡Hola! Así sonará tu presentación.',
  fr: 'Bonjour ! Voici comment votre présentation sonnera.',
  de: 'Hallo! So wird deine Präsentation klingen.',
  it: 'Ciao! Ecco come suonerà la tua presentazione.',
  pt: 'Olá! É assim que a sua apresentação vai soar.',
  ru: 'Привет! Так будет звучать ваша презентация.',
  hi: 'नमस्ते! आपकी प्रस्तुति ऐसी सुनाई देगी।',
  ar: 'مرحبًا! هكذا سيبدو عرضك التقديمي.'
};

/* ---------------- settings storage ---------------- */

function load() {
  return new Promise((r) => chrome.storage.sync.get(KEY, (v) => r(S.mergeSettings((v && v[KEY]) || {}))));
}

let saveTimer = null;
function save(patch) {
  if (patch.tonePreset && patch.tonePreset !== 'custom') Object.assign(patch, S.applyTonePreset(patch.tonePreset));
  else if ('rate' in patch || 'pitch' in patch) {
    patch.tonePreset = S.detectPreset('rate' in patch ? patch.rate : settings.rate, 'pitch' in patch ? patch.pitch : settings.pitch);
  }
  settings = S.mergeSettings(patch, settings);
  render();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    chrome.storage.sync.get(KEY, (v) => {
      const stored = Object.assign({}, (v && v[KEY]) || {}, serialisable(settings));
      chrome.storage.sync.set({ [KEY]: stored });
      saveTimer = null;
    });
  }, 250);
}

function serialisable(st) {
  return Object.assign({}, st, { voicePrefs: Object.assign({}, st.voicePrefs) });
}

/* ---------------- rendering ---------------- */

function fmt(key, v) {
  if (key === 'rate') return v.toFixed(2) + '×';
  if (key === 'volume') return Math.round(v * 100) + '%';
  if (key === 'pauseBetweenSlides' || key === 'emptySlideDwell' || key === 'fragmentDelay') return v.toFixed(1) + 's';
  return v.toFixed(2);
}

function render() {
  for (const el of document.querySelectorAll('[data-set]')) {
    const key = el.dataset.set;
    if (el.type === 'checkbox') el.checked = !!settings[key];
    else if (el.id !== 'language' && document.activeElement !== el) el.value = settings[key];
    const out = document.querySelector(`output[data-for=${key}]`);
    if (out) out.textContent = fmt(key, Number(settings[key]));
  }
  renderLanguages();
  renderVoices();
}

function voiceLangs() {
  return Array.from(new Set(voices.map((v) => L.normalizeLang(v.lang)).filter(Boolean))).sort();
}

function renderLanguages() {
  const langs = voiceLangs();
  const sel = $('#language');
  const opts = [new Option('Auto-detect from notes', 'auto')];
  for (const l of langs) opts.push(new Option(`${L.langLabel(l, navigator.language)} — ${l}`, l));
  if (settings.language !== 'auto' && !langs.includes(settings.language)) opts.push(new Option(settings.language, settings.language));
  sel.replaceChildren(...opts);
  sel.value = settings.language;

  const vl = $('#voiceLang');
  const keep = vl.value;
  vl.replaceChildren(...langs.map((l) => new Option(`${L.langLabel(l, navigator.language)} — ${l}`, l)));
  const preferred = keep || (settings.language !== 'auto' ? settings.language : deckLang || navigator.language);
  vl.value = langs.includes(preferred) ? preferred
    : langs.find((l) => L.baseLang(l) === L.baseLang(preferred)) || langs[0] || '';
}

function renderVoices() {
  const lang = $('#voiceLang').value;
  const sel = $('#voice');
  const list = voices.filter((v) => L.normalizeLang(v.lang) === lang);
  const auto = L.pickVoice(voices, lang, {});
  const opts = [new Option(auto ? `Automatic (${auto.name})` : 'Automatic', '')];
  for (const v of list) opts.push(new Option(`${v.name}${v.localService ? '' : ' · online'}`, v.voiceURI));
  sel.replaceChildren(...opts);
  const pref = settings.voicePrefs[lang];
  sel.value = pref && list.some((v) => v.voiceURI === pref) ? pref : '';
}

function loadVoices() {
  voices = speechSynthesis.getVoices();
  render();
}

/* ---------------- tab status & commands ---------------- */

const STATE_TEXT = {
  off: 'Narration off', reading: 'Reading notes', dwell: 'Showing slide (no notes)', fragment: 'Revealing fragments',
  waiting: 'Moving to next slide…', idle: 'On – waiting for you to move', paused: 'Paused', blocked: 'Click the slide once to allow audio'
};

let kokoroInstalled = {};
const LANG_NAMES = { 'en-us': 'English (US)', 'en-gb': 'English (UK)', es: 'Español', fr: 'Français', it: 'Italiano', 'pt-br': 'Português', hi: 'हिन्दी', ja: '日本語', zh: '中文' };
function renderKokoro(detected) {
  const langs = Object.keys(kokoroInstalled.langs || {});
  const core = (kokoroInstalled.core || []).length > 0;
  const el = $('#kokoro-summary');
  if (settings.engine !== 'kokoro') el.textContent = 'Kokoro reads slides with natural local voices once installed.';
  else if (!core) el.textContent = 'Kokoro is selected but not installed yet – slides use Chrome voices until you download it.';
  else el.textContent = `Kokoro: ${langs.length ? langs.map((l) => LANG_NAMES[l] || l).join(', ') : 'no languages yet'}. Other languages use Chrome voices.`;
  $('#deck-box').hidden = !(detected && settings.engine === 'kokoro' && core && langs.length);
  renderSpeedHint();
}

/** Suggest pre-generating when Kokoro has recently been slower than real time on this computer.
 *  The offscreen engine keeps its stats in localStorage, which extension pages share. */
function renderSpeedHint() {
  const el = $('#speed-hint');
  let speed = null;
  try {
    const recent = (JSON.parse(localStorage.getItem('present4u.ttsStats') || '{}').recent) || [];
    const ms = recent.reduce((a, x) => a + x.ms, 0);
    if (recent.length >= 3 && ms > 0) speed = recent.reduce((a, x) => a + x.s, 0) / (ms / 1000);
  } catch (_) { /* no stats yet */ }
  el.hidden = !(speed && speed < 1);
  if (!el.hidden) el.textContent = `Kokoro generates speech at ${speed.toFixed(1)}× real time on this computer, so slides may pause while audio is prepared. Generate the deck's audio before presenting.`;
}

function renderStatus(resp) {
  const detected = resp && resp.detected;
  renderKokoro(detected);
  for (const b of document.querySelectorAll('#transport button')) b.disabled = !detected;
  if (!detected) {
    $('#status').textContent = 'No reveal.js deck detected on this tab.';
    return;
  }
  const st = resp.status || { state: 'off' };
  deckLang = st.lang || deckLang;
  const where = st.total ? `Slide ${st.slideNumber}/${st.total} · ` : '';
  const lang = st.lang && st.state !== 'off' ? ` · ${L.langLabel(st.lang, navigator.language)}` : '';
  $('#status').textContent = where + (STATE_TEXT[st.state] || st.state) + lang + (st.mode === 'dom' ? ' · compat mode' : '');
  const power = $('#powerBtn');
  power.textContent = st.on ? '⏹ Stop' : '▶ Start';
  power.classList.toggle('on', !!st.on);
  $('#pauseBtn').textContent = st.state === 'paused' ? '▶' : '⏸';
}

function poll() {
  if (tabId == null) return renderStatus(null);
  chrome.tabs.sendMessage(tabId, { p4u: true, type: 'get-status' }, (resp) => {
    if (chrome.runtime.lastError) return renderStatus(null);
    renderStatus(resp);
  });
}

function command(name, args) {
  if (tabId == null) return;
  chrome.tabs.sendMessage(tabId, { p4u: true, type: 'command', name, args: args || null }, () => {
    void chrome.runtime.lastError;
    setTimeout(poll, 150);
  });
}

/* ---------------- wiring ---------------- */

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.matches('input[type=range][data-set]')) save({ [el.dataset.set]: parseFloat(el.value) });
});
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.matches('input[type=checkbox][data-set]')) save({ [el.dataset.set]: el.checked });
  else if (el.matches('select[data-set]')) save({ [el.dataset.set]: el.value });
  else if (el.id === 'voiceLang') renderVoices();
  else if (el.id === 'voice') save({ voicePrefs: { [$('#voiceLang').value]: el.value || null } });
});

$('#transport').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cmd]');
  if (b) command(b.dataset.cmd);
});

$('#testVoice').addEventListener('click', () => {
  const lang = $('#voiceLang').value || 'en-US';
  const u = new SpeechSynthesisUtterance(SAMPLES[L.baseLang(lang)] || SAMPLES.en);
  u.lang = lang;
  const v = L.pickVoice(voices, lang, settings.voicePrefs);
  if (v) u.voice = v;
  u.rate = settings.rate; u.pitch = settings.pitch; u.volume = settings.volume;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
});

$('#manage-kokoro').addEventListener('click', () => chrome.runtime.openOptionsPage());

/* Deck audio: generation runs in the background engine and is shown in its own window, so
 * closing this popup never loses it. Here we only open that window and show a one-line status. */
let tabUrl = '';
const DECK_PAGE = 'deck/deck.html';
async function openDeckWindow() {
  if (tabId == null) return;
  const url = chrome.runtime.getURL(`${DECK_PAGE}?tab=${tabId}`);
  const page = chrome.runtime.getURL(DECK_PAGE);
  const ctx = (await chrome.runtime.getContexts({ contextTypes: ['TAB'] }).catch(() => [])).find((c) => (c.documentUrl || '').startsWith(page));
  if (ctx && ctx.tabId != null && ctx.tabId !== -1) {
    if (!(ctx.documentUrl || '').endsWith(`?tab=${tabId}`)) await chrome.tabs.update(ctx.tabId, { url });
    await chrome.windows.update(ctx.windowId, { focused: true });
  } else {
    await chrome.windows.create({ url, type: 'popup', width: 460, height: 680 });
  }
  if (!EMBEDDED) window.close();
}

function renderDeckJob(job) {
  const mine = job && tabUrl && job.deck && job.deck.url === tabUrl.replace(/#.*$/, '');
  const el = $('#deck-status');
  if (!mine) { el.textContent = ''; $('#pregen').textContent = 'Generate audio for this deck'; return; }
  const n = `${job.ready}/${job.total}`;
  el.textContent = job.status === 'running' ? `Generating ${n}…`
    : job.status === 'done' ? `All ${job.total} sentences ready.`
    : job.status === 'cancelled' ? `Stopped at ${n}.` : `Finished with errors (${n}).`;
  $('#pregen').textContent = job.status === 'running' ? 'Show progress' : 'Deck audio…';
}

$('#pregen').addEventListener('click', () => { openDeckWindow(); });
chrome.runtime.onMessage.addListener((m) => {
  if (m && m.p4u === true && m.type === 'deck-job') renderDeckJob(m.job);
});
function loadDeckJob() {
  chrome.runtime.sendMessage({ p4u: true, type: 'tts', op: 'deckStatus' }, (res) => {
    void chrome.runtime.lastError;
    if (res && res.ok) renderDeckJob(res.result);
  });
}

$('#reset').addEventListener('click', () => {
  settings = S.mergeSettings({});
  chrome.storage.sync.set({ [KEY]: serialisable(settings) });
  render();
});

$('#shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

chrome.commands.getAll((cmds) => {
  const names = {
    'toggle-narration': 'Start / stop narration',
    'read-current': 'Read current slide',
    'toggle-auto-advance': 'Toggle auto-advance',
    'pause-resume': 'Pause / resume'
  };
  $('#keys').replaceChildren(...cmds.filter((c) => names[c.name]).map((c) => {
    const li = document.createElement('li');
    li.append(names[c.name]);
    const k = document.createElement('kbd');
    k.textContent = c.shortcut || 'not set';
    li.append(k);
    return li;
  }));
});

chrome.storage.local.get('kokoroInstalled', (v) => { kokoroInstalled = v.kokoroInstalled || {}; renderKokoro(false); });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.kokoroInstalled) { kokoroInstalled = changes.kokoroInstalled.newValue || {}; poll(); }
  if (area === 'sync' && changes[KEY] && !saveTimer) {
    settings = S.mergeSettings(changes[KEY].newValue || {});
    render();
  }
});

(async function init() {
  settings = await load();
  speechSynthesis.addEventListener('voiceschanged', loadVoices);
  loadVoices();
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  tabId = tab && !/^chrome-extension:/.test(tab.url || '') ? tab.id : null;
  tabUrl = (tab && tab.url) || '';
  if (EMBEDDED) return;
  loadDeckJob();
  poll();
  setInterval(poll, 1000);
})();
