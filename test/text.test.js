const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../extension/content/core/text.js');

test('notesHtmlToText strips tags and keeps block boundaries as lines', () => {
  const html = '<p>Hello <b>world</b>.</p><ul><li>One</li><li>Two &amp; three</li></ul>Line<br>break';
  assert.equal(T.notesHtmlToText(html), 'Hello world.\nOne\nTwo & three\nLine\nbreak');
});

test('notesHtmlToText drops scripts, styles, comments; decodes entities', () => {
  const html = '<style>p{}</style><!-- hi --><script>alert(1)</script>Caf&eacute; &#169; &#x4F60;&nbsp;ok';
  // &eacute; is not in the named table, so it is left as-is; numeric entities decode.
  assert.equal(T.notesHtmlToText(html), 'Caf&eacute; © 你 ok');
});

test('notesHtmlToText handles plain text and empties', () => {
  assert.equal(T.notesHtmlToText('  just   text  '), 'just text');
  assert.equal(T.notesHtmlToText(''), '');
  assert.equal(T.notesHtmlToText(null), '');
});

test('buildSegments splits into sentences', () => {
  const segs = T.buildSegments('First sentence. Second one! Third?', 'en');
  assert.deepEqual(segs.map((s) => s.text), ['First sentence.', 'Second one!', 'Third?']);
});

test('buildSegments splits CJK sentences', () => {
  const segs = T.buildSegments('这是第一句。这是第二句！第三句？', 'zh-CN');
  assert.equal(segs.length, 3);
  assert.equal(segs[0].text, '这是第一句。');
});

test('buildSegments treats each line separately', () => {
  const segs = T.buildSegments('Bullet one\nBullet two', 'en');
  assert.deepEqual(segs.map((s) => s.text), ['Bullet one', 'Bullet two']);
});

test('pause directives become pause segments', () => {
  const segs = T.buildSegments('Hello. [pause 2] World. [pause 500ms] Again [pause] end [PAUSE: 1.5s]', 'en');
  assert.deepEqual(segs, [
    { type: 'speech', text: 'Hello.' },
    { type: 'pause', ms: 2000 },
    { type: 'speech', text: 'World.' },
    { type: 'pause', ms: 500 },
    { type: 'speech', text: 'Again' },
    { type: 'pause', ms: 1000 },
    { type: 'speech', text: 'end' },
    { type: 'pause', ms: 1500 }
  ]);
});

test('punctuation-only chunks are dropped', () => {
  const segs = T.buildSegments('— … !', 'en');
  assert.equal(segs.length, 0);
});

test('splitLong breaks long sentences under the limit', () => {
  const long = Array.from({ length: 40 }, (_, i) => `clause number ${i}`).join(', ') + '.';
  const parts = T.splitLong(long, 100);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(p.length <= 100, p);
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), long);
});

test('splitLong hard-cuts unbroken CJK text', () => {
  const s = '字'.repeat(250);
  const parts = T.splitLong(s, 100);
  assert.deepEqual(parts.map((p) => p.length), [100, 100, 50]);
});

test('stripDirectives removes pause markers', () => {
  assert.equal(T.stripDirectives('a [pause 3] b'), 'a b');
});

test('buildSegments shortens a long first sentence at a clause boundary', () => {
  const segs = T.buildSegments('Today we are going to look at how the presenter works, and why it reads your notes aloud so naturally. Next.', 'en');
  assert.deepEqual(segs.map((s) => s.text), [
    'Today we are going to look at how the presenter works,',
    'and why it reads your notes aloud so naturally.',
    'Next.'
  ]);
  assert.ok(segs[0].text.length <= T.FIRST_CHUNK.max);
});

test('buildSegments cuts a long first sentence before a conjunction when there is no comma', () => {
  const segs = T.buildSegments('Today we are going to look at how the presenter works and why it reads your notes aloud so very naturally every time.', 'en');
  assert.deepEqual(segs.map((s) => s.text), [
    'Today we are going to look at how the presenter works',
    'and why it reads your notes aloud so very naturally every time.'
  ]);
});

test('buildSegments leaves short first sentences and later sentences alone', () => {
  const later = 'Another, longer sentence that should not be split at all because it is not the first one on the slide.';
  assert.deepEqual(T.buildSegments('Short one. ' + later, 'en').map((s) => s.text), ['Short one.', later]);
  const first = 'A first sentence of moderate length, under eighty characters.';
  assert.deepEqual(T.buildSegments(first, 'en').map((s) => s.text), [first]);
});

test('buildSegments shortens a long first CJK sentence at a clause mark', () => {
  const segs = T.buildSegments('大家好，今天我们来看看这个功能是怎么工作的，以及为什么它能够如此自然地朗读你的演讲备注内容。', 'zh-CN');
  assert.deepEqual(segs.map((s) => s.text), ['大家好，今天我们来看看这个功能是怎么工作的，', '以及为什么它能够如此自然地朗读你的演讲备注内容。']);
});

test('splitHead does not cut inside numbers or leave tiny pieces', () => {
  assert.deepEqual(T.splitHead('Prices rose 1,000 percent in a single year while wages stagnated, which surprised economists.'),
    ['Prices rose 1,000 percent in a single year while wages stagnated,', 'which surprised economists.']);
  const one = 'x'.repeat(120);
  assert.deepEqual(T.splitHead(one), [one]);
});
