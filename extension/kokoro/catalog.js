// Kokoro-82M v1.0 pack catalog: what can be downloaded, from where, and how big it is.
// Shared by the options page, the offscreen engine and tests.
//
// Everything is stored in Cache Storage under the canonical Hugging Face URL, which is exactly
// where transformers.js ('transformers-cache') and kokoro-js ('kokoro-voices') look first. So
// the libraries never download anything themselves; the pack installer controls all downloads
// (progress, cancel, optional mirror for tests).

export const HF_REPO = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const HF_BASE = `https://huggingface.co/${HF_REPO}/resolve/main`;
export const VOICE_BYTES = 522240;

export const CACHES = {
  model: 'transformers-cache', // read by transformers.js
  voices: 'kokoro-voices', // read by kokoro-js
  packs: 'present4u-packs' // our extras (Japanese dictionary)
};

export const MODELS = {
  q8: {
    label: 'Standard (8-bit, 92 MB)',
    hint: 'Fastest on CPU. Recommended for most computers.',
    files: ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx'],
    bytes: 92361116 + 8000
  },
  fp32: {
    label: 'High quality (32-bit, 326 MB)',
    hint: 'Slightly cleaner audio. Use with a GPU (WebGPU); slow on CPU.',
    files: ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model.onnx'],
    bytes: 325532232 + 8000
  }
};

const KUROMOJI_FILES = ['base', 'cc', 'check', 'tid', 'tid_map', 'tid_pos', 'unk', 'unk_char', 'unk_compat', 'unk_invoke', 'unk_map', 'unk_pos'];
export const KUROMOJI_BASE = 'https://cdn.jsdelivr.net/npm/kuromoji@0.1.2/dict/';
export const JA_WORDS_URL = 'https://cdn.jsdelivr.net/gh/hexgrad/misaki@main/misaki/data/ja_words.txt';

// Display metadata for English voices comes from kokoro-js' own table (grades A–F).
const EN_GRADES = {
  af_heart: 'A', af_bella: 'A-', af_nicole: 'B-', af_aoede: 'C+', af_kore: 'C+', af_sarah: 'C+',
  af_alloy: 'C', af_nova: 'C', af_sky: 'C-', af_jessica: 'D', af_river: 'D',
  am_fenrir: 'C+', am_michael: 'C+', am_puck: 'C+', am_echo: 'D', am_eric: 'D', am_liam: 'D', am_onyx: 'D', am_santa: 'D-', am_adam: 'F+',
  bf_emma: 'B-', bf_isabella: 'C', bf_alice: 'D', bf_lily: 'D', bm_george: 'C', bm_fable: 'C', bm_lewis: 'D+', bm_daniel: 'D'
};

export const LANGS = [
  { id: 'en-us', label: 'English (US)', native: 'English (US)', g2p: 'en', defaults: ['af_heart', 'am_michael'],
    voices: ['af_heart', 'af_bella', 'af_nicole', 'af_aoede', 'af_kore', 'af_sarah', 'af_alloy', 'af_nova', 'af_sky', 'af_jessica', 'af_river',
      'am_michael', 'am_fenrir', 'am_puck', 'am_echo', 'am_eric', 'am_liam', 'am_onyx', 'am_santa', 'am_adam'],
    sample: 'Hello! This is how your presentation will sound.' },
  { id: 'en-gb', label: 'English (UK)', native: 'English (UK)', g2p: 'en', defaults: ['bf_emma', 'bm_george'],
    voices: ['bf_emma', 'bf_isabella', 'bf_alice', 'bf_lily', 'bm_george', 'bm_fable', 'bm_lewis', 'bm_daniel'],
    sample: 'Hello! This is how your presentation will sound.' },
  { id: 'es', label: 'Spanish', native: 'Español', g2p: 'espeak', defaults: ['ef_dora'],
    voices: ['ef_dora', 'em_alex', 'em_santa'], sample: '¡Hola! Así sonará tu presentación.' },
  { id: 'fr', label: 'French', native: 'Français', g2p: 'espeak', defaults: ['ff_siwis'],
    voices: ['ff_siwis'], sample: 'Bonjour ! Voici comment votre présentation sonnera.' },
  { id: 'it', label: 'Italian', native: 'Italiano', g2p: 'espeak', defaults: ['if_sara'],
    voices: ['if_sara', 'im_nicola'], sample: 'Ciao! Ecco come suonerà la tua presentazione.' },
  { id: 'pt-br', label: 'Portuguese (Brazil)', native: 'Português (BR)', g2p: 'espeak', defaults: ['pf_dora'],
    voices: ['pf_dora', 'pm_alex', 'pm_santa'], sample: 'Olá! É assim que a sua apresentação vai soar.' },
  { id: 'hi', label: 'Hindi', native: 'हिन्दी', g2p: 'espeak', defaults: ['hf_alpha'],
    voices: ['hf_alpha', 'hf_beta', 'hm_omega', 'hm_psi'], sample: 'नमस्ते! आपकी प्रस्तुति ऐसी सुनाई देगी।' },
  { id: 'ja', label: 'Japanese', native: '日本語', g2p: 'ja', defaults: ['jf_alpha'],
    voices: ['jf_alpha', 'jf_gongitsune', 'jf_nezumi', 'jf_tebukuro', 'jm_kumo'],
    sample: 'こんにちは。プレゼンテーションはこのように聞こえます。',
    extras: { label: 'Japanese dictionary', bytes: 17791956 + 1921140,
      files: [...KUROMOJI_FILES.map((f) => KUROMOJI_BASE + f + '.dat.gz'), JA_WORDS_URL] } },
  { id: 'zh', label: 'Chinese (Mandarin)', native: '中文', g2p: 'zh', defaults: ['zf_xiaobei', 'zm_yunjian'],
    voices: ['zf_xiaobei', 'zf_xiaoni', 'zf_xiaoxiao', 'zf_xiaoyi', 'zm_yunjian', 'zm_yunxi', 'zm_yunxia', 'zm_yunyang'],
    sample: '你好！这就是你的演示文稿听起来的样子。' }
];

export const LANG_BY_ID = Object.fromEntries(LANGS.map((l) => [l.id, l]));

export function voiceInfo(id) {
  const [prefix, raw] = id.split('_');
  const name = raw.charAt(0).toUpperCase() + raw.slice(1);
  return { id, name, gender: prefix[1] === 'f' ? 'female' : 'male', grade: EN_GRADES[id] || null };
}

export const voiceUrl = (id) => `${HF_BASE}/voices/${id}.bin`;
export const modelUrl = (file) => `${HF_BASE}/${file}`;

/** Bytes to download for a language with the given voices (extras included if not yet present). */
export function langBytes(langId, voices, { withExtras = true } = {}) {
  const l = LANG_BY_ID[langId];
  return voices.length * VOICE_BYTES + (withExtras && l.extras ? l.extras.bytes : 0);
}

/** Rewrite a canonical URL to a mirror (used by tests to avoid hitting the real CDNs). */
export function mirrored(url, mirror) {
  if (!mirror) return url;
  return mirror.replace(/\/$/, '') + '/' + url.replace(/^https?:\/\//, '');
}
