// End-to-end test of the local Kokoro engine:
//   options page → download model + languages (from a local mirror of Hugging Face/jsDelivr)
//   → present the demo deck → check routing (Kokoro vs Chrome), the audio cache, live speed
//   changes and removing a language.
//
//   CHROME=/path/to/chromium node test/e2e-kokoro.mjs
//
// The first run downloads the Kokoro model files (~92 MB) once into P4U_TEST_CACHE
// (default: node_modules/.cache/present4u-e2e). Voices and the Japanese dictionary come from
// node_modules. Chrome's speechSynthesis is stubbed so fallback speech is observable.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, launch, extensionId, openPage, clickPanel, sleep, SPEECH_STUB } from './lib/harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = process.env.P4U_TEST_CACHE || path.join(ROOT, 'node_modules', '.cache', 'present4u-e2e');
const CHROME = process.env.CHROME || 'chromium';
const HF = 'huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main';

/* ---------------- build the mirror ---------------- */
async function download(url, dest) {
  if (fs.existsSync(dest)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  process.stdout.write(`  downloading ${url} … `);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  fs.writeFileSync(dest + '.part', Buffer.from(await res.arrayBuffer()));
  fs.renameSync(dest + '.part', dest);
  console.log('ok');
}
const mirrorDir = path.join(CACHE, 'mirror');
for (const f of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx']) {
  await download(`https://${HF}/${f}`, path.join(mirrorDir, HF, f));
}
fs.mkdirSync(path.join(mirrorDir, HF, 'voices'), { recursive: true });
for (const v of fs.readdirSync(path.join(ROOT, 'node_modules/kokoro-js/voices'))) {
  const dest = path.join(mirrorDir, HF, 'voices', v);
  if (!fs.existsSync(dest)) fs.copyFileSync(path.join(ROOT, 'node_modules/kokoro-js/voices', v), dest);
}
const kuroDest = path.join(mirrorDir, 'cdn.jsdelivr.net/npm/kuromoji@0.1.2/dict');
fs.mkdirSync(kuroDest, { recursive: true });
for (const f of fs.readdirSync(path.join(ROOT, 'node_modules/kuromoji/dict'))) {
  if (!fs.existsSync(path.join(kuroDest, f))) fs.copyFileSync(path.join(ROOT, 'node_modules/kuromoji/dict', f), path.join(kuroDest, f));
}
await download('https://cdn.jsdelivr.net/gh/hexgrad/misaki@main/misaki/data/ja_words.txt',
  path.join(mirrorDir, 'cdn.jsdelivr.net/gh/hexgrad/misaki@main/misaki/data/ja_words.txt'));

/* ---------------- run ---------------- */
const mirrorLog = [];
const mirror = await serve(mirrorDir, { log: mirrorLog });
const demo = await serve(path.join(ROOT, 'demo'));
const browser = await launch(CHROME, path.join(ROOT, 'extension'));
const cdp = browser.cdp;
let failures = 0;
const assert = (c, m) => { if (!c) throw new Error(m); };
async function check(name, fn) {
  const t0 = Date.now();
  try { await fn(); console.log(`ok   ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
  catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); }
}

const extId = await extensionId(cdp);
const options = await openPage(cdp, `chrome-extension://${extId}/options/options.html`);
await options.waitFor('document.querySelector("#langs details")', 10000, 'options rendered');
await options.evaluate(`chrome.storage.local.set({ kokoroMirror: ${JSON.stringify(mirror.url)} })`);
const engine = (op, extra = {}) => options.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ p4u: true, type: 'tts', op, ...extra })}).then(r => r.result)`);
const settingsNow = () => options.evaluate('chrome.storage.sync.get("settings").then(v => v.settings || {})');

await check('options: download model, English and Chinese from the mirror', async () => {
  // English (US) card: open it and click its download button (also installs the core model).
  await options.evaluate(`(() => { const d = document.querySelector('details[data-lang="en-us"]'); d.open = true; d.querySelector('.row-buttons button').click(); })()`);
  await options.waitFor(`!document.querySelector('#progress').hidden`, 5000, 'progress bar shown');
  await options.waitFor(`document.querySelector('#progress').hidden`, 180000, 'download finished');
  await options.waitFor(`/voices? installed/.test(document.querySelector('details[data-lang="en-us"] .badge').textContent)`, 10000, 'English installed');
  await options.evaluate(`(() => { const d = document.querySelector('details[data-lang="zh"]'); d.open = true; d.querySelector('.row-buttons button').click(); })()`);
  await options.waitFor(`/voices? installed/.test(document.querySelector('details[data-lang="zh"] .badge').textContent)`, 120000, 'Chinese installed');
  const st = await settingsNow();
  assert(st.engine === 'kokoro', 'engine switched to kokoro after first install, got ' + st.engine);
  const inst = await options.evaluate('chrome.storage.local.get("kokoroInstalled").then(v => v.kokoroInstalled)');
  assert(inst.core.includes('q8'), 'core installed: ' + JSON.stringify(inst));
  assert(JSON.stringify(inst.langs['en-us']) === '["af_heart","am_michael"]', 'en voices: ' + JSON.stringify(inst.langs));
  assert(inst.langs.zh && inst.langs.zh.length === 2, 'zh voices: ' + JSON.stringify(inst.langs));
  assert(!inst.langs.ja, 'ja not installed');
  assert(mirrorLog.every((l) => l.status === 200), 'mirror misses: ' + JSON.stringify(mirrorLog.filter((l) => l.status !== 200)));
  assert(mirrorLog.some((l) => l.url.endsWith('model_quantized.onnx')), 'model fetched through the mirror');
});

await check('playback: the current sentence is synthesized before lookahead', async () => {
  const voice = { lang: 'zh', voice: 'zf_xiaobei' };
  const current = { ...voice, text: '你好！这就是你的演示文稿听起来的样子。' };
  const next = { ...voice, text: '大家好，今天我们来看看这个功能是怎么工作的。' };
  const runId = 'lookahead-order';
  const cacheReady = (item) => `chrome.runtime.sendMessage(${JSON.stringify({
    p4u: true, type: 'tts', op: 'prefetch', items: [item], dryRun: true
  })}).then(r => r.result?.cached === 1)`;
  await engine('warmup');
  try {
    const started = Date.now();
    const segments = [current, next].map(({ text }) => ({ type: 'speech', text }));
    assert((await engine('speak', { ...voice, runId, segments, volume: 0 }))?.started, 'playback started');
    await options.waitFor(cacheReady(current), 120000, 'current sentence cached');
    assert(!(await options.evaluate(cacheReady(next))), 'lookahead was synthesized before the current sentence');
    console.log(`     first sentence ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    await options.waitFor(cacheReady(next), 120000, 'lookahead cached during playback');
  } finally {
    await engine('stop', { runId });
  }
});

const setThreads = (n) => options.evaluate(`chrome.storage.sync.get('settings').then(v => chrome.storage.sync.set({ settings: { ...(v.settings || {}), kokoroThreads: ${n} } }))`);
const recentSpeed = async (last) => {
  const r = ((await engine('status')).stats.recent || []).slice(-last);
  const ms = r.reduce((a, x) => a + x.ms, 0);
  return ms ? r.reduce((a, x) => a + x.s, 0) / (ms / 1000) : null;
};
// Generate uncached sentences and wait until they are all in the cache.
async function generate(texts) {
  const items = texts.map((text) => ({ text, lang: 'en-us', voice: 'af_heart' }));
  await engine('prefetch', { items, priority: 'high' });
  await options.waitFor(`chrome.runtime.sendMessage(${JSON.stringify({ p4u: true, type: 'tts', op: 'prefetch', items, dryRun: true })}).then(r => r.result?.cached === ${items.length})`, 300000, 'sentences generated');
}

await check('engine: runs multi-threaded on the CPU', async () => {
  const d = await engine('warmup');
  assert(d.isolated === true, 'offscreen worker is not cross-origin isolated: ' + JSON.stringify(d));
  assert(d.threads > 1, 'expected more than one thread: ' + JSON.stringify(d));
  const speed = await recentSpeed(20);
  console.log(`     ${d.device} · ${d.threads} threads · ${speed ? speed.toFixed(2) + '× real time' : 'no speed yet'}`);
});

await check('engine: changing CPU threads restarts the engine with the new count', async () => {
  try {
    await setThreads(2);
    assert((await engine('warmup')).threads === 2, 'threads not applied');
    await generate([`Thread check number ${Date.now()}, generated with two threads.`]);
  } finally {
    await setThreads(0);
  }
  assert((await engine('warmup')).threads > 1, 'automatic threads restored');
});

if (process.env.P4U_BENCH) {
  const BENCH_TEXT = [
    'Welcome everyone, and thank you for joining this session today.',
    'We will walk through the architecture, the main design decisions, and the results so far.',
    'The first part covers how speaker notes are turned into speech.',
    'After that, we look at caching and how slides are prepared ahead of time.',
    'Finally, there is time for questions at the end.'
  ];
  const counts = (process.env.P4U_BENCH_THREADS || '1,4,0').split(',').map(Number);
  for (const n of counts) {
    await setThreads(n);
    const d = await engine('warmup');
    await generate(['Warm up sentence ' + Date.now() + '.']);
    const tag = ` (${n}-${Date.now()})`;
    const t0 = Date.now();
    await generate(BENCH_TEXT.map((t) => t.replace(/\.$/, tag + '.')));
    const speed = await recentSpeed(BENCH_TEXT.length);
    console.log(`bench threads=${n || 'auto'} (${d.threads}): ${speed.toFixed(2)}× real time, ${((Date.now() - t0) / 1000).toFixed(1)}s for ${BENCH_TEXT.length} sentences`);
  }
  await setThreads(0);
}

// Capture engine events reaching the page (MAIN world) to see which engine read what.
const EVENTS = `window.__tts = []; window.addEventListener('message', (e) => { const d = e.data; if (d && d.__p4u && d.dir === 'to-page' && d.type === 'tts-event') window.__tts.push(d.payload); });`;
const page = await openPage(cdp, `${demo.url}/index.html`, { preload: SPEECH_STUB + EVENTS });
const kokoroChunks = () => page.evaluate('window.__tts.filter(e => e.event === "chunk").map(e => e.text)');

await check('deck: English slide is read by Kokoro, not the Chrome voice', async () => {
  await page.waitFor(`!!document.getElementById('present4u-root')`, 20000, 'panel injected');
  await sleep(500);
  await clickPanel(page, 'data-set', 'autoAdvance'); // manual mode keeps the test short
  await clickPanel(page, 'data-act', 'play');
  await page.waitFor(`window.__tts.some(e => e.event === 'chunk' && /Welcome to the Present4U demo/.test(e.text))`, 120000, 'Kokoro chunk for slide 1');
  await page.waitFor(`window.__tts.some(e => e.event === 'done' && e.completed)`, 120000, 'slide 1 finished');
  const spoken = await page.evaluate('window.__spoken.map(s => s.text)');
  assert(!spoken.some((t) => /Welcome/.test(t)), 'Chrome voice must not read slide 1: ' + JSON.stringify(spoken));
  assert(await page.evaluate('Reveal.getIndices().h === 0'), 'auto-advance off keeps slide 1');
});

await check('deck: Chinese slide uses Kokoro, Japanese (not installed) falls back to Chrome', async () => {
  await page.evaluate('Reveal.slide(3)');
  await page.waitFor(`window.__tts.some(e => e.event === 'chunk' && /中文/.test(e.text))`, 120000, 'Kokoro chunk for the Chinese slide');
  await page.evaluate('Reveal.slide(5)');
  await page.waitFor(`window.__spoken.some(s => /日本語/.test(s.text))`, 15000, 'Chrome voice read the Japanese slide');
  const zhByChrome = await page.evaluate('window.__spoken.some(s => /中文/.test(s.text))');
  assert(!zhByChrome, 'Chinese must not be read by the Chrome voice');
});

await check('cache: revisiting a slide and changing speed generate no new audio', async () => {
  await sleep(1500);
  const before = (await engine('status')).stats;
  const n0 = await page.evaluate('window.__tts.length');
  await page.evaluate('Reveal.slide(0)');
  await page.waitFor(`window.__tts.slice(${n0}).some(e => e.event === 'done' && e.completed)`, 60000, 'slide 1 replayed');
  const replay = await page.evaluate(`window.__tts.slice(${n0})`);
  assert(!replay.some((e) => e.event === 'preparing'), 'replay should come from the cache: ' + JSON.stringify(replay.map((e) => e.event)));
  await options.evaluate(`chrome.storage.sync.get('settings').then(v => chrome.storage.sync.set({ settings: Object.assign({}, v.settings, { rate: 1.5, tonePreset: 'custom' }) }))`);
  await sleep(800);
  const n1 = await page.evaluate('window.__tts.length');
  await page.evaluate('Reveal.slide(1)'); await sleep(300); await page.evaluate('Reveal.slide(0)');
  await page.waitFor(`window.__tts.slice(${n1}).filter(e => e.event === 'done' && e.completed).length >= 1`, 60000, 'slide 1 at 1.5×');
  const after = (await engine('status')).stats;
  // Slide 2 may be generated by the background prefetch; slide 1 must not be generated again.
  const slide1 = await page.evaluate(`window.__tts.slice(${n1}).filter(e => e.event === 'preparing').length`);
  assert(slide1 === 0, 'no preparing events after speed change');
  assert(after.hits > before.hits, `cache hits grew (${before.hits} → ${after.hits})`);
});

await check('removing Chinese makes its slide fall back to Chrome', async () => {
  await options.evaluate(`(() => { const d = document.querySelector('details[data-lang="zh"]'); d.open = true; [...d.querySelectorAll('button')].find(b => /Remove language/.test(b.textContent)).click(); })()`);
  await options.waitFor(`document.querySelector('details[data-lang="zh"] .badge').textContent === 'Not installed'`, 20000, 'zh removed');
  await sleep(800);
  await page.evaluate('Reveal.slide(3)');
  await page.waitFor(`window.__spoken.some(s => /中文/.test(s.text))`, 15000, 'Chrome voice read Chinese after removal');
});

await check('zh: English words inside Chinese are phonemized, not passed as raw letters', async () => {
  const { phonemes } = await engine('phonemize', { lang: 'zh', text: '今天我们讨论 Python 和 machine learning。' });
  assert(phonemes && !/Python|machine|learning/.test(phonemes), 'raw English left in: ' + phonemes);
  assert(/θ/.test(phonemes), 'expected English phonemes for "Python": ' + phonemes);
});

const deckTabId = await options.evaluate(`chrome.tabs.query({}).then(ts => ts.find(t => /index\.html/.test(t.url || '')).id)`);
const deckUrl = `chrome-extension://${extId}/deck/deck.html?tab=${deckTabId}`;
// Save into the origin-private file system instead of a picked folder (pickers can't be automated).
await options.evaluate(`import('/kokoro/folder.js').then(async (f) => f.setFolder(await navigator.storage.getDirectory()))`);
// Every deck-job broadcast, seen from a page that stays open.
await options.evaluate(`window.__jobs = []; chrome.runtime.onMessage.addListener((m) => { if (m && m.type === 'deck-job') window.__jobs.push(m.job); })`);

await check('deck window: counts the deck and generates it in the background', async () => {
  const win = await openPage(cdp, deckUrl);
  try {
    await win.waitFor(`!document.querySelector('#plan').hidden && /Generate|Save/.test(document.querySelector('#start').textContent)`, 30000, 'plan shown');
    const stats = await win.evaluate(`[...document.querySelectorAll('#plan-stats b')].map(b => Number(b.textContent))`);
    const [, total, cached, todo] = stats;
    assert(total > 3 && cached >= 2 && todo === total - cached, 'plan stats: ' + JSON.stringify(stats));
    await win.evaluate(`document.querySelector('#start').click()`);
    await win.waitFor(`!document.querySelector('#job').hidden && document.querySelectorAll('#slides li').length > 0`, 10000, 'job view shown');
  } finally {
    await win.close(); // closing the window must not stop generation
  }
  await sleep(500);
  const n0 = await options.evaluate('window.__jobs.length');
  await options.waitFor(`chrome.runtime.sendMessage({ p4u: true, type: 'tts', op: 'deckStatus' }).then(r => r.result && r.result.status === 'done')`, 300000, 'deck job finished with the window closed');
  const jobs = await options.evaluate('window.__jobs');
  assert(jobs.length > n0, 'deck-job events kept arriving after the window closed');
  const last = jobs[jobs.length - 1];
  assert(last.status === 'done' && last.ready === last.total, 'final job: ' + JSON.stringify({ status: last.status, ready: last.ready, total: last.total }));
});

const opfsFiles = `navigator.storage.getDirectory().then(async (d) => { const out = []; for await (const [name, h] of d.entries()) if (name.endsWith('.p4uaudio')) out.push({ name, size: (await h.getFile()).size }); return out; })`;

await check('deck window: reopening it saves the finished deck as one .p4uaudio file', async () => {
  const win = await openPage(cdp, deckUrl);
  try {
    await win.waitFor(`/^Saved/.test(document.querySelector('#file-status').textContent)`, 30000, 'file saved');
    const files = await options.evaluate(opfsFiles);
    assert(files.length === 1 && files[0].size > 10000, 'saved files: ' + JSON.stringify(files));
    console.log(`     ${files[0].name} · ${(files[0].size / 1e6).toFixed(1)} MB`);
  } finally {
    await win.close();
  }
});

await check('deck window: after clearing the cache, the deck is restored from the saved file', async () => {
  await engine('cacheClear');
  const win = await openPage(cdp, deckUrl);
  try {
    // Reopened after "done": go back to a fresh count.
    await win.waitFor(`!document.querySelector('#resume').hidden`, 30000, 'finished job shown');
    await win.evaluate(`document.querySelector('#resume').click()`);
    await win.waitFor(`!document.querySelector('#plan').hidden && !document.querySelector('#restore-row').hidden`, 30000, 'restore offered');
    const cachedBefore = await win.evaluate(`Number(document.querySelectorAll('#plan-stats b')[2].textContent)`);
    assert(cachedBefore === 0, 'cache was cleared, cached = ' + cachedBefore);
    await win.evaluate(`document.querySelector('#restore').click()`);
    await win.waitFor(`/^Imported/.test(document.querySelector('#file-status').textContent)`, 30000, 'imported');
    await win.waitFor(`(() => { const b = [...document.querySelectorAll('#plan-stats b')].map(x => Number(x.textContent)); return b[3] === 0 && b[2] === b[1]; })()`, 10000, 'everything cached again');
  } finally {
    await win.close();
  }
  // And it plays from the cache: reading slide 1 again generates nothing.
  const n0 = await page.evaluate('window.__tts.length');
  await page.evaluate('Reveal.slide(1)'); await sleep(300); await page.evaluate('Reveal.slide(0)');
  await page.waitFor(`window.__tts.slice(${n0}).some(e => e.event === 'chunk')`, 60000, 'slide 1 played');
  const prep = await page.evaluate(`window.__tts.slice(${n0}).filter(e => e.event === 'preparing').length`);
  assert(prep === 0, 'restored audio should play without generating');
});

if (failures) {
  console.log('\n--- page console ---\n' + page.logs.slice(-15).join('\n'));
  console.log('--- options console ---\n' + options.logs.slice(-15).join('\n'));
}
await browser.close();
mirror.close();
demo.close();
console.log(failures ? `\n${failures} failed` : '\nall Kokoro e2e checks passed');
process.exit(failures ? 1 : 0);
