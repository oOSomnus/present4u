// Copies / bundles third-party code the Kokoro engine needs into extension/vendor/.
// Manifest V3 forbids remotely hosted code, so every JS/WASM file must ship in the extension;
// only data (model weights, voices, dictionaries) is downloaded at runtime.
//
//   npm install && npm run build
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NM = path.join(ROOT, 'node_modules');
const OUT = path.join(ROOT, 'extension', 'vendor');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'ort'), { recursive: true });

const copy = (from, to) => {
  fs.copyFileSync(path.join(NM, from), path.join(OUT, to));
  console.log('copied ', to, (fs.statSync(path.join(OUT, to)).size / 1e6).toFixed(1) + ' MB');
};

// Kokoro (bundles transformers.js + onnxruntime-web JS + the English phonemizer)
copy('kokoro-js/dist/kokoro.web.js', 'kokoro.web.js');
// kokoro-js' exported `env` only exposes wasmPaths. Add numThreads next to it so the engine can
// size ONNX Runtime's thread pool (its own default is capped at 4). The names are minified, so
// capture them; fail the build if the shape changes rather than silently losing the setting.
{
  const file = path.join(OUT, 'kokoro.web.js');
  const src = fs.readFileSync(file, 'utf8');
  const re = /(const \w+=\{)(set wasmPaths\((\w+)\)\{(\w+)\.backends\.onnx\.wasm\.wasmPaths=\3\})/;
  const m = src.match(re);
  if (!m) throw new Error('kokoro.web.js: could not find the exported env object to add numThreads; update scripts/build-vendor.mjs');
  const ortEnv = m[4] + '.backends.onnx.wasm';
  let patched = src.replace(re, `$1set numThreads(n){${ortEnv}.numThreads=n},get numThreads(){return ${ortEnv}.numThreads},$2`);
  // Also export kokoro-js' English phonemizer (phonemize(text, "a"|"b")), so English words inside
  // Chinese notes get the same phonemes the English voices use.
  const fns = [...patched.matchAll(/async function (\w+)\(\w+,\w+="a",\w+=!0\)\{\w+&&\(\w+=function\(\w+\)\{return \w+\.replace\(\/\[‘’\]\/g/g)];
  if (fns.length !== 1) throw new Error(`kokoro.web.js: expected one English phonemize function, found ${fns.length}; update scripts/build-vendor.mjs`);
  const exp = /export\{([^}]*)\};?\s*$/;
  if (!exp.test(patched)) throw new Error('kokoro.web.js: export list not found; update scripts/build-vendor.mjs');
  patched = patched.replace(exp, (_, list) => `export{${list},${fns[0][1]} as phonemize};`);
  fs.writeFileSync(file, patched);
  console.log('patched kokoro.web.js (env.numThreads, phonemize export)');
}
// ONNX Runtime WASM; must match the ORT version bundled inside kokoro.web.js
copy('onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs', 'ort/ort-wasm-simd-threaded.jsep.mjs');
copy('onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm', 'ort/ort-wasm-simd-threaded.jsep.wasm');
// espeak-ng (all languages) for es / fr / it / pt-br / hi
copy('espeak-ng/dist/espeak-ng.js', 'espeak-ng.js');
copy('espeak-ng/dist/espeak-ng.wasm', 'espeak-ng.wasm');

// pinyin-pro (Chinese readings)
await build({
  stdin: { contents: "export { pinyin } from 'pinyin-pro';", resolveDir: ROOT },
  bundle: true, format: 'esm', platform: 'browser', minify: true, legalComments: 'none',
  outfile: path.join(OUT, 'pinyin-pro.js')
});
console.log('bundled pinyin-pro.js');

// kuromoji (Japanese readings) with a loader that reads the dictionary from Cache Storage
await build({
  stdin: {
    contents: "import kuromoji from 'kuromoji'; export default kuromoji;",
    resolveDir: ROOT
  },
  bundle: true, format: 'esm', platform: 'browser', minify: true, legalComments: 'none',
  outfile: path.join(OUT, 'kuromoji.js'),
  plugins: [{
    name: 'kuromoji-cache-loader',
    setup(b) {
      b.onResolve({ filter: /NodeDictionaryLoader(\.js)?$/ }, () => ({ path: path.join(ROOT, 'scripts', 'kuromoji-cache-loader.cjs') }));
      b.onResolve({ filter: /^path$/ }, () => ({ path: 'path', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'module.exports = { join: (...a) => a.join("/").replace(/([^:])\\/{2,}/g, "$1/") };' }));
    }
  }]
});
console.log('bundled kuromoji.js');
