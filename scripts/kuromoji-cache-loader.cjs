// Replacement for kuromoji's dictionary loader (bundled by scripts/build-vendor.mjs).
// Reads the gzipped dictionary files from Cache Storage (filled when the Japanese pack is
// installed), falling back to the network, and gunzips them with DecompressionStream.
'use strict';
var DictionaryLoader = require('../node_modules/kuromoji/src/loader/DictionaryLoader.js');

var CACHE = 'present4u-packs';

function CacheDictionaryLoader(dicPath) {
  DictionaryLoader.apply(this, [dicPath]);
}
CacheDictionaryLoader.prototype = Object.create(DictionaryLoader.prototype);

CacheDictionaryLoader.prototype.loadArrayBuffer = function (url, callback) {
  (async function () {
    var res = null;
    try { res = await (await caches.open(CACHE)).match(url); } catch (e) { /* no cache */ }
    if (!res) {
      res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
    }
    var stream = res.body.pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).arrayBuffer();
  })().then(function (buf) { callback(null, buf); }, function (err) { callback(err, null); });
};

module.exports = CacheDictionaryLoader;
