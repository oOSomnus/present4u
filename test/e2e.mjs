// End-to-end smoke test: loads the unpacked extension into Chromium, opens the demo decks and
// drives the in-page panel through the Chrome DevTools Protocol. speechSynthesis is stubbed so
// the run is deterministic and silent; everything else (injection, bridge, storage, language
// detection, reveal.js navigation) is real.
//
//   CHROME=/path/to/chromium node test/e2e.mjs
//
// Needs network access for reveal.js from the CDN. Use a Chromium/Chrome-for-Testing build:
// branded Google Chrome ≥137 ignores --load-extension.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extensionId } from './lib/harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = process.env.EXT_DIR || path.join(ROOT, 'extension');
const CHROME = process.env.CHROME || 'chromium';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- static server for demo/ ---------------- */
const server = http.createServer((req, res) => {
  const file = path.join(ROOT, 'demo', decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(path.join(ROOT, 'demo')) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

/* ---------------- launch browser ---------------- */
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'p4u-e2e-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
  '--window-size=1280,800', 'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((resolve, reject) => {
  let buf = '';
  chrome.stderr.on('data', (d) => {
    buf += d;
    const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) resolve(m[1]);
  });
  chrome.on('exit', (c) => reject(new Error('chrome exited ' + c + '\n' + buf)));
  setTimeout(() => reject(new Error('chrome did not start\n' + buf)), 20000);
});

/* ---------------- minimal CDP client ---------------- */
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let msgId = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(m.error.message)) : resolve(m.result);
  }
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++msgId;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});

const STUB = `(() => {
  const voices = [
    { voiceURI: 'en', name: 'Microsoft Andrew Online (Natural) - English (United States)', lang: 'en-US', localService: true, default: true },
    { voiceURI: 'zh', name: 'Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)', lang: 'zh-CN', localService: true, default: false },
    { voiceURI: 'es', name: 'Microsoft Elvira Online (Natural) - Spanish (Spain)', lang: 'es-ES', localService: true, default: false },
    { voiceURI: 'ja', name: 'Microsoft Nanami Online (Natural) - Japanese (Japan)', lang: 'ja-JP', localService: true, default: false },
    { voiceURI: 'fr', name: 'Microsoft Denise Online (Natural) - French (France)', lang: 'fr-FR', localService: true, default: false }
  ];
  window.__spoken = [];
  let queue = [], current = null, timer = null;
  function pump() {
    if (current || !queue.length) return;
    current = queue.shift();
    window.__spoken.push({ text: current.text, lang: current.lang, voice: current.voice && current.voice.name, rate: current.rate, pitch: current.pitch });
    timer = setTimeout(() => {
      current.onstart && current.onstart({});
      timer = setTimeout(() => { const u = current; current = null; u.onend && u.onend({}); pump(); }, 150);
    }, 30);
  }
  const synth = {
    get speaking() { return !!current; }, get pending() { return queue.length > 0; }, paused: false,
    getVoices: () => voices, addEventListener() {}, removeEventListener() {},
    speak(u) { queue.push(u); pump(); },
    cancel() { queue = []; clearTimeout(timer); if (current) { const u = current; current = null; u.onerror && u.onerror({ error: 'interrupted' }); } },
    pause() {}, resume() {}
  };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; this.lang = ''; this.voice = null; this.rate = 1; this.pitch = 1; this.volume = 1; } };
})();`;

async function openPage(url) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => send(m, p, sessionId);
  await s('Page.enable');
  await s('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
  await s('Page.navigate', { url });
  const evaluate = async (expr) => {
    const r = await s('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description));
    return r.result.value;
  };
  const waitFor = async (expr, ms = 15000, label = expr) => {
    const t0 = Date.now();
    for (;;) {
      try { if (await evaluate(expr)) return; } catch (_) { /* page not ready */ }
      if (Date.now() - t0 > ms) throw new Error('Timed out waiting for: ' + label);
      await sleep(200);
    }
  };
  // Click an element inside the panel's closed shadow root (DOM.getDocument pierces it).
  const clickPanel = async (attr, value) => {
    const { root } = await s('DOM.getDocument', { depth: -1, pierce: true });
    let found = null;
    (function walk(n) {
      if (found || !n) return;
      const a = n.attributes || [];
      for (let i = 0; i < a.length; i += 2) if (a[i] === attr && a[i + 1] === value) { found = n; return; }
      [...(n.children || []), ...(n.shadowRoots || []), n.contentDocument].forEach(walk);
    })(root);
    if (!found) throw new Error(`panel element [${attr}=${value}] not found`);
    const { model } = await s('DOM.getBoxModel', { backendNodeId: found.backendNodeId });
    const q = model.content;
    const x = (q[0] + q[4]) / 2, y = (q[1] + q[5]) / 2;
    for (const type of ['mousePressed', 'mouseReleased']) {
      await s('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
  };
  // Every visible element inside the panel must sit within the panel's own box.
  const panelOverflow = async () => {
    const { root } = await s('DOM.getDocument', { depth: -1, pierce: true });
    let panel = null;
    const inside = [];
    (function walk(n, inPanel) {
      if (!n) return;
      const a = n.attributes || [];
      let isPanel = false;
      for (let i = 0; i < a.length; i += 2) if (a[i] === 'class' && /(^| )panel( |$)/.test(a[i + 1])) isPanel = true;
      if (isPanel) panel = n;
      const nowIn = inPanel || isPanel;
      if (nowIn && !isPanel && n.nodeType === 1) inside.push(n);
      [...(n.children || []), ...(n.shadowRoots || [])].forEach((c) => walk(c, nowIn));
    })(root, false);
    if (!panel) throw new Error('panel not found');
    const box = async (n) => {
      try { const { model } = await s('DOM.getBoxModel', { backendNodeId: n.backendNodeId }); const q = model.border; return { l: q[0], t: q[1], r: q[4], b: q[5] }; }
      catch (_) { return null; } // not rendered
    };
    const pb = await box(panel);
    const bad = [];
    for (const n of inside) {
      const b = await box(n);
      if (b && (b.r > pb.r + 0.5 || b.l < pb.l - 0.5)) bad.push(`${n.localName}.${(n.attributes || []).join('=')} → ${Math.round(b.l)}..${Math.round(b.r)} (panel ${Math.round(pb.l)}..${Math.round(pb.r)})`);
    }
    if (process.env.DEBUG) console.log('     [debug] panel', JSON.stringify(pb), 'checked', inside.length);
    return bad;
  };
  const key = async (k, code) => {
    for (const type of ['keyDown', 'keyUp']) {
      await s('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
    }
  };
  const screenshot = async (name) => {
    if (!process.env.SCREENSHOT_DIR) return;
    const { data } = await s('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(process.env.SCREENSHOT_DIR, name + '.png'), Buffer.from(data, 'base64'));
  };
  return { evaluate, waitFor, clickPanel, key, screenshot, panelOverflow, close: () => send('Target.closeTarget', { targetId }) };
}

/* ---------------- tests ---------------- */
let failures = 0;
async function check(name, fn) {
  const t0 = Date.now();
  try { await fn(); console.log(`ok   ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
  catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };
const spoken = (p) => p.evaluate('window.__spoken');

await check('index.html: auto-presents the whole deck (API mode)', async () => {
  const p = await openPage(`${BASE}/index.html`);
  await p.waitFor(`!!document.getElementById('present4u-root')`, 20000, 'panel injected');
  await sleep(300);
  const overflow = await p.panelOverflow();
  await p.screenshot('panel');
  assert(!overflow.length, 'panel controls overflow the panel:\n     ' + overflow.join('\n     '));
  await p.clickPanel('data-act', 'play');
  await p.waitFor(`Reveal.getIndices().h >= 1`, 15000, 'advance to slide 2');
  let sp = await spoken(p);
  assert(/Welcome to the Present4U demo/.test(sp[0].text), 'first utterance: ' + JSON.stringify(sp[0]));
  assert(sp[0].lang.startsWith('en'), 'english lang: ' + sp[0].lang);

  await p.waitFor(`Reveal.getIndices().h === 1 && window.__spoken.some(s => /three fragments/.test(s.text))`, 15000, 'reading slide 2');
  await sleep(900);
  await p.screenshot('reading');
  await p.waitFor(`Reveal.getIndices().h >= 2`, 20000, 'leave fragment slide');
  const frags = await p.evaluate(`document.querySelectorAll('.slides > section:nth-child(2) .fragment.visible').length`);
  assert(frags === 3, 'all 3 fragments revealed before moving on, got ' + frags);

  await p.waitFor(`document.querySelector('.slides > section:last-child').classList.contains('present')`, 60000, 'reach last slide');
  await p.waitFor(`window.__spoken.some(s => /end of the demo/.test(s.text))`, 15000, 'last notes read');
  sp = await spoken(p);
  const nested = sp.find((s) => /data-notes attribute/.test(s.text));
  assert(nested && Math.abs(nested.rate - 1.3) < 1e-6, 'vertical slide read with data-ap-rate 1.3: ' + JSON.stringify(nested));
  const zh = sp.find((s) => /[一-鿿]/.test(s.text) && !/[぀-ヿ]/.test(s.text));
  assert(zh && zh.lang.startsWith('zh') && /Xiaoxiao/.test(zh.voice), 'chinese detected: ' + JSON.stringify(zh));
  const es = sp.find((s) => /español/.test(s.text));
  assert(es && es.lang === 'es-ES' && /Elvira/.test(es.voice), 'spanish via lang attr: ' + JSON.stringify(es));
  const ja = sp.find((s) => /日本語/.test(s.text));
  assert(ja && ja.lang === 'ja-JP' && /Nanami/.test(ja.voice), 'japanese via data-ap-lang: ' + JSON.stringify(ja));
  assert(!sp.some((s) => /never hear/.test(s.text)), 'data-ap-skip slide must not be read');
  assert(!sp.some((s) => /\[pause/i.test(s.text)), 'pause directive must not be spoken');
  await p.close();
});

await check('module.html: auto-presents without a global Reveal (DOM mode)', async () => {
  const p = await openPage(`${BASE}/module.html`);
  await p.waitFor(`!!document.getElementById('present4u-root')`, 20000, 'panel injected');
  assert(await p.evaluate(`typeof window.Reveal === 'undefined'`), 'no global Reveal');
  await p.clickPanel('data-act', 'play');
  await p.waitFor(`window.__spoken.some(s => /détectée automatiquement/.test(s.text))`, 40000, 'french slide read');
  const sp = await spoken(p);
  assert(sp.some((s) => /slide below it/.test(s.text)), 'vertical child read');
  const fr = sp.find((s) => /français/.test(s.text));
  assert(fr.lang.startsWith('fr') && /Denise/.test(fr.voice), 'french detected: ' + JSON.stringify(fr));
  const frags = await p.evaluate(`document.querySelectorAll('.slides > section:nth-child(2) .fragment.visible').length`);
  assert(frags === 2, 'fragments revealed in DOM mode, got ' + frags);
  await p.close();
});

await check('index.html: manual mode – auto-advance off, arrow keys trigger reading', async () => {
  const p = await openPage(`${BASE}/index.html`);
  await p.waitFor(`!!document.getElementById('present4u-root')`, 20000, 'panel injected');
  await p.clickPanel('data-set', 'autoAdvance'); // turn off
  await p.clickPanel('data-act', 'play');
  await p.waitFor(`window.__spoken.length >= 2`, 10000, 'slide 1 read');
  await sleep(3500);
  assert(await p.evaluate(`Reveal.getIndices().h === 0`), 'stays on slide 1 with auto-advance off');
  await p.key('ArrowRight', 39);
  await p.waitFor(`window.__spoken.some(s => /three fragments/.test(s.text))`, 8000, 'slide 2 read after arrow key');
  await p.key('ArrowLeft', 37); // fragments: first ArrowLeft may step back a fragment; slide 2 has none shown
  await p.waitFor(`Reveal.getIndices().h === 0`, 5000, 'back to slide 1');
  await p.waitFor(`window.__spoken.filter(s => /Welcome/.test(s.text)).length >= 2`, 8000, 'slide 1 re-read after going back');
  await p.clickPanel('data-set', 'autoAdvance'); // restore setting
  await p.close();
});

await check('presenter injected again into an open deck (as after an extension update) replaces the old copy', async () => {
  const p = await openPage(`${BASE}/index.html`);
  await p.waitFor(`!!document.getElementById('present4u-root')`, 20000, 'panel injected');
  await p.evaluate(`window.__oldRoot = document.getElementById('present4u-root'); window.__oldInstance = window.__present4uInstance`);
  const extId = await extensionId({ send });
  const { targetInfos } = await send('Target.getTargets');
  const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extId}/`));
  const { sessionId } = await send('Target.attachToTarget', { targetId: sw.targetId, flatten: true });
  const r = await send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression:
    `chrome.tabs.query({}).then(ts => ts.find(t => /index\\.html/.test(t.url || ''))).then(t => chrome.scripting.executeScript({ target: { tabId: t.id }, world: 'MAIN', files: MAIN_WORLD_FILES })).then(() => 'ok')` }, sessionId);
  assert(r.result.value === 'ok', 're-inject: ' + JSON.stringify(r));
  await p.waitFor(`window.__present4uInstance !== window.__oldInstance && window.__oldInstance.destroyed && !!document.getElementById('present4u-root') && document.getElementById('present4u-root') !== window.__oldRoot`, 15000, 'fresh instance replaced the old one');
  assert(await p.evaluate(`document.querySelectorAll('#present4u-root').length === 1`), 'exactly one panel');
  const n = await p.evaluate('window.__spoken.length');
  await p.clickPanel('data-act', 'read');
  await p.waitFor(`window.__spoken.length > ${n}`, 8000, 'new instance reads the slide');
  await sleep(600);
  const texts = await p.evaluate(`window.__spoken.slice(${n}).map(s => s.text)`);
  assert(texts.filter((t) => /Welcome/.test(t)).length === 1, 'read once, not by two copies: ' + JSON.stringify(texts));
  await p.close();
});

await check('popup: settings page renders and persists a change', async () => {
  const extId = await extensionId({ send });
  const p = await openPage(`chrome-extension://${extId}/popup/popup.html`);
  await p.waitFor(`document.querySelectorAll('#language option').length > 3`, 10000, 'language list filled from voices');
  assert(await p.evaluate(`document.querySelector('#tonePreset').value === 'neutral'`), 'default tone preset');
  await p.evaluate(`(() => { const el = document.querySelector('#tonePreset'); el.value = 'energetic'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await p.waitFor(`new Promise(r => chrome.storage.sync.get('settings', v => r(v.settings && v.settings.tonePreset === 'energetic' && v.settings.rate === 1.15)))`, 5000, 'preset saved with its rate');
  assert(await p.evaluate(`document.querySelector('output[data-for=rate]').textContent === '1.15×'`), 'rate output updated');
  await p.close();
});

ws.close();
chrome.kill();
await new Promise((r) => chrome.once('exit', r));
server.close();
try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (_) { /* chrome helpers may still hold files */ }
console.log(failures ? `\n${failures} failed` : '\nall e2e checks passed');
process.exit(failures ? 1 : 0);
