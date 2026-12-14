import { test } from 'node:test';
import { SpeedMeter, formatDuration, progressPercent, sendingText } from '../src/client/upload-progress';
import assert from 'node:assert/strict';
import {
  decodeMediaName,
  encodeMediaName,
  formatBytes,
  isInline,
  isMediaName,
  mediaEntriesIn,
  nameFromCaption,
  planMediaNames,
  renameMediaInBody,
  defaultCaption,
  mediaFilesIn,
  mediaKind,
  mediaType,
  newVoiceName,
  uniqueMediaName,
} from '../src/shared/media';

test('media names: plain file names are accepted, paths and odd characters are not', () => {
  for (const ok of ['voice-20261128-193012-k3f9.weba', 'a.ogg', 'Budget 2026 (final).xlsx', 'Bericht für Müller.pdf', 'README']) {
    assert.equal(isMediaName(ok), true, ok);
  }
  for (const bad of ['../x.pdf', 'a/b.pdf', 'a\\b.pdf', '.hidden', 'x.', 'x ', 'a:b.pdf', 'a*.pdf', '', 'x'.repeat(121), 'a\u0000b']) {
    assert.equal(isMediaName(bad), false, JSON.stringify(bad));
  }
});

test('kinds, content types and what may open in the browser', () => {
  assert.equal(mediaKind('a.WEBA'), 'audio');
  assert.equal(mediaKind('a.mp4'), 'video');
  assert.equal(mediaKind('a.webm'), 'video');
  assert.equal(mediaKind('shot.PNG'), 'image');
  assert.equal(mediaKind('a.xlsx'), 'file');
  assert.equal(mediaKind('noext'), 'file');
  assert.equal(mediaType('a.m4a'), 'audio/mp4');
  assert.equal(mediaType('a.pdf'), 'application/pdf');
  assert.equal(mediaType('a.html'), 'application/octet-stream');
  assert.equal(mediaType('a.svg'), 'application/octet-stream');
  assert.equal(isInline('a.mp4'), true);
  assert.equal(isInline('a.pdf'), true);
  assert.equal(isInline('a.docx'), false);
  assert.equal(isInline('a.html'), false);
  assert.equal(isInline('a.svg'), false);
});

test('file names survive the trip into note.md and back', () => {
  for (const n of ['Budget 2026 (final).xlsx', 'Bericht für Müller.pdf', "it's 100%.docx", 'a+b&c.txt']) {
    const enc = encodeMediaName(n);
    assert.ok(!/[\s()]/.test(enc), enc);
    assert.equal(decodeMediaName(enc), n);
  }
  assert.equal(decodeMediaName('%2E%2E%2Fx.pdf'), null, 'an encoded path is refused');
  assert.equal(decodeMediaName('%E0%A4%A'), null, 'broken encoding is refused');
});

test('mediaFilesIn lists each referenced file once, decoded', () => {
  const body = 'x\n\n![one](media/a.weba)\n\n![t\\]wo](media/Budget%202026.xlsx)\n\n![again](media/a.weba)\n\n![web](https://x/y.png)\n\n![bad](media/..%2Fz.pdf)';
  assert.deepEqual(mediaFilesIn(body), ['a.weba', 'Budget 2026.xlsx']);
});

test('voice file names are unique-looking and valid', () => {
  const n = newVoiceName('weba', new Date(2026, 10, 28, 19, 30, 12), 'K3f9zz');
  assert.equal(n, 'voice-20261128-193012-k3f9.weba');
  assert.equal(isMediaName(n), true);
});

test('picked files keep their name; clashes get (2), (3); pasted pictures become screenshots', () => {
  const now = new Date(2026, 10, 28, 19, 30, 12);
  const taken = new Set<string>();
  assert.equal(uniqueMediaName('Budget 2026.xlsx', taken, '', now), 'Budget 2026.xlsx');
  taken.add('Budget 2026.xlsx');
  assert.equal(uniqueMediaName('budget 2026.XLSX', taken, '', now), 'budget 2026 (2).XLSX');
  taken.add('budget 2026 (2).XLSX');
  assert.equal(uniqueMediaName('Budget 2026.xlsx', taken, '', now), 'Budget 2026 (3).xlsx');
  assert.equal(uniqueMediaName('image.png', new Set(), 'image/png', now), 'screenshot-20261128-193012.png');
  assert.equal(uniqueMediaName('', new Set(), 'image/jpeg', now), 'screenshot-20261128-193012.jpg');
  assert.equal(uniqueMediaName('a/b:c?.pdf', new Set(), '', now), 'a_b_c_.pdf');
  assert.equal(uniqueMediaName('..hidden.txt', new Set(), '', now), 'hidden.txt');
  const long = uniqueMediaName('x'.repeat(300) + '.pdf', new Set(), '', now);
  assert.ok(long.length <= 120 && long.endsWith('.pdf') && isMediaName(long));
});

test('sizes read well', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(2 * 1024 * 1024), '2.0 MB');
  assert.equal(formatBytes(120 * 1024 * 1024), '120 MB');
});

test('names from captions: safe for a file name, original extension, no doubling, numbers on clashes', () => {
  const none = new Set<string>();
  assert.equal(defaultCaption('Budget 2026 (final).xlsx'), 'Budget 2026 (final)');
  assert.equal(defaultCaption('README'), 'README');
  assert.equal(nameFromCaption('Q3 numbers', 'a.xlsx', none), 'Q3 numbers.xlsx');
  assert.equal(nameFromCaption('Lecture: part 1?', 'a.mp4', none), 'Lecture- part 1-.mp4');
  assert.equal(nameFromCaption('movie.MP4', 'a.mp4', none), 'movie.mp4', 'a typed extension is not doubled');
  assert.equal(nameFromCaption('  ', 'Clip 1.mp4', none), 'Clip 1.mp4', 'empty caption: original name');
  assert.equal(nameFromCaption('..hidden..', 'a.pdf', none), 'hidden.pdf');
  assert.equal(nameFromCaption('Plan', 'a.xlsx', new Set(['plan.XLSX'])), 'Plan (2).xlsx');
  assert.equal(nameFromCaption('_parts', 'x', none), '_parts-1', 'the reserved name is avoided');
  assert.equal(nameFromCaption('x'.repeat(300), 'a.pdf', none).length <= 120, true);
  for (const c of ['a/b', 'x'.repeat(300), '???', 'ünï cödé 😀', 'con.', '.']) assert.ok(isMediaName(nameFromCaption(c, 'f.pdf', none)), c);
});

test('naming plan: only new files are renamed, their captions are read from the note, and the note text follows', () => {
  const body = 'text\n\n![Plan](media/a.xlsx)\n\n![Plan](media/b.xlsx)\n\n![Old caption](media/Saved%20file.pdf)\n\n![Esc \\[x\\]](media/c.png)';
  const entries = mediaEntriesIn(body, (f) => f !== 'Saved file.pdf');
  assert.deepEqual(entries.map((e) => [e.file, e.caption, e.rename]), [['a.xlsx', 'Plan', true], ['b.xlsx', 'Plan', true], ['Saved file.pdf', 'Old caption', false], ['c.png', 'Esc [x]', true]]);
  const plan = planMediaNames(entries);
  assert.deepEqual([...plan], [['a.xlsx', 'Plan.xlsx'], ['b.xlsx', 'Plan (2).xlsx'], ['c.png', 'Esc [x].png']]);
  assert.equal(
    renameMediaInBody(body, plan),
    'text\n\n![Plan](media/Plan.xlsx)\n\n![Plan](media/Plan%20%282%29.xlsx)\n\n![Old caption](media/Saved%20file.pdf)\n\n![Esc \\[x\\]](media/Esc%20%5Bx%5D.png)',
  );
  // a saved file keeps its name even when a new caption would clash with it
  const clash = planMediaNames([{ file: 'Plan.xlsx', caption: 'Old', rename: false }, { file: 'n.xlsx', caption: 'Plan', rename: true }]);
  assert.equal(clash.get('n.xlsx'), 'Plan (2).xlsx');
});

test('a picture width (the markdown title) does not hide the picture from file lists, captions, search or renaming', () => {
  const body = 'Row: ![One](media/a.png "width=40%") ![Two](media/Saved%20file.png "width=60%")';
  assert.deepEqual(mediaFilesIn(body), ['a.png', 'Saved file.png']);
  assert.deepEqual(mediaEntriesIn(body, (f) => f === 'a.png').map((e) => [e.file, e.caption, e.rename]), [['a.png', 'One', true], ['Saved file.png', 'Two', false]]);
  assert.equal(renameMediaInBody(body, new Map([['a.png', 'One.png']])), 'Row: ![One](media/One.png "width=40%") ![Two](media/Saved%20file.png "width=60%")');
});

test('upload meter: speed over a sliding window, time left, readable text', () => {
  let t = 0;
  const m = new SpeedMeter(4000, () => t);
  assert.equal(m.speed(), 0);
  assert.equal(m.eta(1000), null);
  m.add(0);
  t = 200;
  m.add(1_000_000);
  assert.equal(m.speed(), 0, 'too early to tell');
  t = 1000;
  m.add(5_000_000);
  assert.equal(m.speed(), 5_000_000);
  assert.equal(m.eta(10_000_000), 2);
  t = 20_000;
  m.add(5_000_000);
  t = 21_000;
  m.add(7_000_000); // the old samples fell out of the window
  assert.equal(m.speed(), 2_000_000);
  assert.equal(formatDuration(5), '5 s');
  assert.equal(formatDuration(75), '1 min 15 s');
  assert.equal(formatDuration(3700), '1 h 01 min');
  const v = { name: 'a', index: 1, count: 1, sent: 25 * 1024 * 1024, total: 100 * 1024 * 1024, speed: 5 * 1024 * 1024, eta: 15, stage: 'sending' as const };
  assert.equal(progressPercent(v), 25);
  assert.equal(sendingText(v), '25% · 25 MB of 100 MB · 5.0 MB/s · about 15 s left');
  assert.equal(sendingText({ ...v, speed: 0, eta: null }), '25% · 25 MB of 100 MB');
});
