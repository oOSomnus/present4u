// Kokoro inference worker (module worker inside the offscreen document).
// Messages: { id, op, ...args } → replies { id, ok, result | error }.
//   load      { dtype, device }               → { device, dtype }
//   synth     { text, lang, voice }           → { wav: ArrayBuffer, durationMs, phonemes }
//   phonemize { text, lang }                  → { phonemes }
import { KokoroTTS, env, phonemize as enPhonemize } from '../vendor/kokoro.web.js';
import { pinyin } from '../vendor/pinyin-pro.js';
import kuromoji from '../vendor/kuromoji.js';
import ESpeakNG from '../vendor/espeak-ng.js';
import { createZhG2P } from './g2p/zh.js';
import { createJaG2P } from './g2p/ja.js';
import { createEspeakG2P } from './g2p/espeak.js';
import { HF_REPO, LANG_BY_ID, KUROMOJI_BASE, JA_WORDS_URL, CACHES } from './catalog.js';

env.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;

let tts = null;
let loaded = null; // { dtype, device }

/* ---------------- G2P back-ends (lazy) ---------------- */

let espeakWasm = null;
async function runEspeak(voice, lines) {
  if (!espeakWasm) espeakWasm = WebAssembly.compileStreaming(fetch(new URL('../vendor/espeak-ng.wasm', import.meta.url)));
  const compiled = await espeakWasm;
  const inst = await ESpeakNG({
    arguments: ['--phonout', 'generated', '-q', '--ipa', '--tie=^', '-v', voice, '-f', 'in.txt'],
    print() {}, printErr() {},
    instantiateWasm(imports, done) { WebAssembly.instantiate(compiled, imports).then((i) => done(i)); return {}; },
    preRun: [(M) => M.FS.writeFile('in.txt', lines.map((l) => l + '.').join('\n') + '\n')]
  });
  const out = inst.FS.readFile('generated', { encoding: 'utf8' }).split('\n');
  return out.slice(0, lines.length);
}
const espeakG2P = createEspeakG2P({ runEspeak });

let zhG2P = null;
// English words inside Chinese notes use kokoro-js' English (US) phonemizer, not raw letters.
const getZh = () => (zhG2P ||= createZhG2P({ pinyin, en: (words) => Promise.all(words.map((w) => enPhonemize(w, 'a'))) }));

let jaG2Pp = null;
function getJa() {
  if (!jaG2Pp) {
    jaG2Pp = (async () => {
      const tokenizer = await new Promise((resolve, reject) => kuromoji.builder({ dicPath: KUROMOJI_BASE }).build((e, t) => (e ? reject(e) : resolve(t))));
      let jaWords = null;
      try {
        const res = await (await caches.open(CACHES.packs)).match(JA_WORDS_URL);
        if (res) jaWords = new Set((await res.text()).split('\n').map((s) => s.trim()).filter(Boolean));
      } catch (_) { /* spacing only */ }
      return createJaG2P({ tokenize: (t) => tokenizer.tokenize(t), jaWords });
    })();
    jaG2Pp.catch(() => { jaG2Pp = null; });
  }
  return jaG2Pp;
}

async function phonemize(text, lang) {
  const info = LANG_BY_ID[lang];
  if (!info) throw new Error('No Kokoro language ' + lang);
  switch (info.g2p) {
    case 'en': return null; // handled by kokoro-js itself
    case 'espeak': return espeakG2P(text, lang);
    case 'zh': return getZh()(text);
    case 'ja': return (await getJa())(text);
    default: throw new Error('Unknown G2P ' + info.g2p);
  }
}

/* ---------------- audio ---------------- */

function toWav16(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

// The 8-bit (q8) model produces unintelligible audio on WebGPU (the voice still sounds like a
// voice, but the words are garbage), so WebGPU is only used with the fp32 model.
async function pickDevice(requested, dtype) {
  if (requested === 'wasm') return 'wasm';
  if (dtype !== 'fp32') {
    if (requested === 'webgpu') console.warn('[Present4U] The ' + dtype + ' model is not reliable on WebGPU, using WASM');
    return 'wasm';
  }
  if (await hasGpu()) return 'webgpu';
  if (requested === 'webgpu') console.warn('[Present4U] WebGPU unavailable, using WASM');
  return 'wasm';
}

async function hasGpu() {
  if (typeof navigator === 'undefined' || !navigator.gpu) return false;
  try { return !!(await navigator.gpu.requestAdapter()); } catch (_) { return false; }
}

/** 0 = automatic: up to 4 threads, leaving cores for the browser. Benchmarked on a 12-core machine:
 *  1 thread 0.50× real time, 4 → 0.74×, 8 → 0.75×, 10 → 0.75×, so more threads only cost CPU. */
function resolveThreads(requested, cores) {
  const n = Math.round(Number(requested) || 0);
  if (n > 0) return n;
  return Math.max(1, Math.min(4, (cores || 4) - 2));
}

// ONNX Runtime creates its thread pool once per worker, so the thread count is fixed by the
// first load; the offscreen page restarts the worker when the setting changes.
let threadsSet = null;

async function load({ dtype = 'q8', device = 'auto', threads = 0 }) {
  const dev = await pickDevice(device, dtype);
  if (threadsSet == null) {
    threadsSet = self.crossOriginIsolated ? resolveThreads(threads, navigator.hardwareConcurrency) : 1;
    env.numThreads = threadsSet;
  }
  if (!(tts && loaded && loaded.dtype === dtype && loaded.device === dev)) {
    tts = await KokoroTTS.from_pretrained(HF_REPO, { dtype, device: dev });
  }
  loaded = { dtype, device: dev, threads: env.numThreads || threadsSet, isolated: !!self.crossOriginIsolated, gpu: await hasGpu() };
  return loaded;
}

async function synth({ text, lang, voice }) {
  if (!tts) throw new Error('Model not loaded');
  const info = LANG_BY_ID[lang];
  let audio, phonemes = null;
  if (info.g2p === 'en') {
    audio = await tts.generate(text, { voice });
  } else {
    phonemes = await phonemize(text, lang);
    if (!phonemes || !phonemes.trim()) return { wav: null, durationMs: 0, phonemes };
    const { input_ids } = tts.tokenizer(phonemes, { truncation: true });
    audio = await tts.generate_from_ids(input_ids, { voice });
  }
  const wav = toWav16(audio.audio, audio.sampling_rate);
  return { wav, durationMs: (audio.audio.length / audio.sampling_rate) * 1000, phonemes };
}

self.onmessage = async (e) => {
  const { id, op } = e.data || {};
  try {
    let result;
    if (op === 'load') result = await load(e.data);
    else if (op === 'synth') result = await synth(e.data);
    else if (op === 'phonemize') result = { phonemes: await phonemize(e.data.text, e.data.lang) };
    else throw new Error('unknown op ' + op);
    self.postMessage({ id, ok: true, result }, result && result.wav ? [result.wav] : []);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
