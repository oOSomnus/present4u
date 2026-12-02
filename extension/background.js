/* Present4U – service worker: keyboard commands, toolbar badge, on-demand injection,
 * and the relay between pages and the offscreen Kokoro engine. */
'use strict';

const BADGE = {
  reading: { text: '▶', color: '#22c55e' },
  dwell: { text: '▶', color: '#22c55e' },
  fragment: { text: '▶', color: '#22c55e' },
  waiting: { text: '▶', color: '#22c55e' },
  idle: { text: 'ON', color: '#3b82f6' },
  paused: { text: 'II', color: '#f59e0b' },
  blocked: { text: '!', color: '#ef4444' }
};

const MAIN_WORLD_FILES = [
  'content/core/settings.js',
  'content/core/text.js',
  'content/core/lang.js',
  'content/core/adapter.js',
  'content/core/speaker.js',
  'content/core/router-speaker.js',
  'content/core/presenter.js',
  'content/ui/panel.js',
  'content/main.js'
];

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

/* ---------------- offscreen engine ---------------- */

let creating = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: 'offscreen/offscreen.html',
      reasons: ['AUDIO_PLAYBACK', 'WORKERS'],
      justification: 'Runs the local Kokoro text-to-speech model and plays narration audio.'
    }).catch((e) => { if (!/single offscreen/i.test(String(e))) throw e; }).finally(() => { creating = null; });
  }
  await creating;
}

async function engineConfig() {
  const [{ settings = {} }, { kokoroInstalled = {}, kokoroMirror = null }] = await Promise.all([
    chrome.storage.sync.get('settings'),
    chrome.storage.local.get(['kokoroInstalled', 'kokoroMirror'])
  ]);
  const cores = kokoroInstalled.core || [];
  const want = settings.kokoroQuality || 'q8';
  return {
    dtype: cores.includes(want) ? want : cores[0] || want,
    device: settings.kokoroDevice || 'auto',
    threads: Math.max(0, Math.round(Number(settings.kokoroThreads) || 0)),
    cacheMaxMB: settings.cacheMaxMB || 500,
    mirror: kokoroMirror
  };
}

async function toEngine(msg) {
  await ensureOffscreen();
  const payload = Object.assign({}, msg, { target: 'offscreen', config: await engineConfig() });
  delete payload.p4u; delete payload.type;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await chrome.runtime.sendMessage(payload);
      if (!res) throw new Error('No response from engine');
      if (!res.ok) throw new Error(res.error);
      return res.result;
    } catch (e) {
      if (attempt < 3 && /Receiving end does not exist|No response/.test(String(e))) { await new Promise((r) => setTimeout(r, 150)); continue; }
      throw e;
    }
  }
}

async function refreshInstalled(packs) {
  try {
    const status = packs || (await toEngine({ op: 'packsStatus' }));
    await chrome.storage.local.set({ kokoroInstalled: { core: status.core, langs: status.langs } });
    return status;
  } catch (e) {
    console.warn('[Present4U] could not read pack status', e);
    return null;
  }
}

/* ---------------- getting the bridge into pages ---------------- */

const INJECTABLE = /^(https?|file):/;

/** Inject the isolated-world bridge (it is idempotent). */
function injectBridge(tabId) {
  return chrome.scripting.executeScript({ target: { tabId }, files: ['content/bridge.js'] });
}

// Declarative content scripts only reach pages loaded after install/update. Decks that were
// already open would stay unrecognized until reloaded, so inject into them now.
async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.filter((t) => t.id != null && INJECTABLE.test(t.url || '')).map((t) => injectBridge(t.id).catch(() => {})));
}

chrome.runtime.onInstalled.addListener(() => { refreshInstalled(); injectIntoOpenTabs(); });
chrome.runtime.onStartup.addListener(() => { refreshInstalled(); });

/* ---------------- messages ---------------- */

chrome.commands.onCommand.addListener(async (name) => {
  const tab = await activeTab();
  if (!tab || tab.id == null) return;
  chrome.tabs.sendMessage(tab.id, { p4u: true, type: 'command', name }, () => void chrome.runtime.lastError);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.p4u !== true) return;
  const tabId = sender.tab && sender.tab.id;

  if (msg.type === 'status' && tabId != null) {
    const st = msg.status || {};
    const b = BADGE[st.state] || { text: '', color: '#6b7280' };
    chrome.action.setBadgeText({ tabId, text: b.text });
    chrome.action.setBadgeBackgroundColor({ tabId, color: b.color });
    const where = st.total ? ` – slide ${st.slideNumber}/${st.total}` : '';
    chrome.action.setTitle({ tabId, title: `Present4U: ${st.state || 'off'}${where}` });
  }

  if (msg.type === 'inject' && tabId != null) {
    chrome.scripting.executeScript({
      target: { tabId, frameIds: [sender.frameId || 0] },
      world: 'MAIN',
      files: MAIN_WORLD_FILES
    }).catch((e) => console.warn('[Present4U] inject failed', e));
  }

  if (msg.type === 'open-settings') chrome.runtime.openOptionsPage();

  // Page / options / popup → engine
  if (msg.type === 'tts') {
    const m = Object.assign({}, msg, tabId != null ? { tabId } : {});
    toEngine(m).then(async (result) => {
      if (msg.op === 'packsInstall' || msg.op === 'packsRemove') await refreshInstalled(msg.op === 'packsInstall' ? result.packs : result);
      sendResponse({ ok: true, result });
    }, (e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  // Engine → the tab that started the run
  if (msg.type === 'tts-event' && msg.tabId != null && !sender.tab) {
    chrome.tabs.sendMessage(msg.tabId, msg, () => void chrome.runtime.lastError);
  }
});
