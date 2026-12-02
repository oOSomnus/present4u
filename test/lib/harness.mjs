// Shared harness for browser tests: static servers, Chromium with the extension loaded, and a
// tiny CDP client. Used by test/e2e.mjs and test/e2e-kokoro.mjs.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.js': 'text/javascript' };

/** Serve files under `root`. Adds CORS/CORP headers so extension pages (COEP) can fetch. */
export async function serve(root, { log } = {}) {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(root, rel);
    const headers = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' };
    if (req.method === 'OPTIONS') { res.writeHead(204, headers); return res.end(); }
    let st = null;
    try { st = fs.statSync(file); } catch (_) { /* missing */ }
    if (!file.startsWith(root) || !st || !st.isFile()) { log && log.push({ url: rel, status: 404 }); res.writeHead(404, headers); return res.end(); }
    log && log.push({ url: rel, status: 200 });
    res.writeHead(200, { ...headers, 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-length': st.size });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

export async function launch(chrome, extDir) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'p4u-e2e-'));
  const proc = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, `--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`,
    '--autoplay-policy=no-user-gesture-required', '--window-size=1280,800', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    proc.stderr.on('data', (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) resolve(m[1]); });
    proc.on('exit', (c) => reject(new Error('chrome exited ' + c + '\n' + buf)));
    setTimeout(() => reject(new Error('chrome did not start\n' + buf)), 20000);
  });
  const cdp = await connect(wsUrl);
  return {
    cdp,
    async close() {
      cdp.ws.close();
      proc.kill();
      await new Promise((r) => proc.once('exit', r));
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (_) { /* helpers may hold files */ }
    }
  };
}

export async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    } else if (m.method) listeners.forEach((fn) => fn(m));
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const i = ++id;
    pending.set(i, { resolve, reject });
    ws.send(JSON.stringify({ id: i, method, params, sessionId }));
  });
  return { ws, send, on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
}

/** Find the extension id from its service worker target. */
export async function extensionId(cdp, name = 'Present4U') {
  for (let i = 0; i < 50; i++) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    for (const t of targetInfos.filter((x) => x.type === 'service_worker' && x.url.startsWith('chrome-extension://'))) {
      try {
        const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
        const r = await cdp.send('Runtime.evaluate', { expression: 'chrome.runtime.getManifest().short_name || chrome.runtime.getManifest().name', returnByValue: true }, sessionId);
        await cdp.send('Target.detachFromTarget', { sessionId });
        if (String(r.result.value).includes(name)) return new URL(t.url).host;
      } catch (_) { /* not inspectable */ }
    }
    await sleep(200);
  }
  throw new Error('extension service worker not found');
}

/** Open a page and return helpers bound to it. */
export async function openPage(cdp, url, { preload } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => cdp.send(m, p, sessionId);
  await s('Page.enable');
  await s('Runtime.enable');
  if (preload) await s('Page.addScriptToEvaluateOnNewDocument', { source: preload });
  const logs = [];
  cdp.on((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    if (m.method === 'Runtime.exceptionThrown') logs.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  });
  await s('Page.navigate', { url });
  const evaluate = async (expr) => {
    const r = await s('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expr, ms = 15000, label = expr) => {
    const t0 = Date.now();
    let lastErr = null;
    for (;;) {
      try { if (await evaluate(expr)) return; } catch (e) { lastErr = e; }
      if (Date.now() - t0 > ms) throw new Error('Timed out waiting for: ' + label + (lastErr ? ` (${lastErr.message.split('\n')[0]})` : ''));
      await sleep(200);
    }
  };
  return { s, evaluate, waitFor, logs, sessionId, targetId, close: () => cdp.send('Target.closeTarget', { targetId }) };
}

// Deterministic, silent replacement for window.speechSynthesis that records what is spoken.
export const SPEECH_STUB = `(() => {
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

/** Click an element inside the Present4U panel's closed shadow root (CDP pierces it). */
export async function clickPanel(page, attr, value) {
  const { root } = await page.s('DOM.getDocument', { depth: -1, pierce: true });
  let found = null;
  (function walk(n) {
    if (found || !n) return;
    const a = n.attributes || [];
    for (let i = 0; i < a.length; i += 2) if (a[i] === attr && a[i + 1] === value) { found = n; return; }
    [...(n.children || []), ...(n.shadowRoots || []), n.contentDocument].forEach(walk);
  })(root);
  if (!found) throw new Error(`panel element [${attr}=${value}] not found`);
  const { model } = await page.s('DOM.getBoxModel', { backendNodeId: found.backendNodeId });
  const q = model.content;
  const x = (q[0] + q[4]) / 2, y = (q[1] + q[5]) / 2;
  for (const type of ['mousePressed', 'mouseReleased']) await page.s('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}
