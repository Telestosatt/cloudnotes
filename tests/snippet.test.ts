import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSnippet } from '../src/shared/snippet';

test('snippet shows plain text only', () => {
  const md = [
    '# H1', '## H2', '<mark>Test</mark> <mark>Highlight</mark> **Bold** *Italic* <u>Underlined</u> ~~Strikes~~',
    '<span style="font-size:24px">Big</span><span style=""></span>',
    '- [ ] milk', '- [x] eggs', '| A | B |', '| --- | ---: |', '| 1 | 2 |',
    '> [!TIP] Remember', '> Save often.', 'See [a link](https://x.y) and >>>NT-1002 now `code`.',
  ].join('\n\n');
  const s = makeSnippet(md, 400);
  assert.equal(s, 'H1 H2 Test Highlight Bold Italic Underlined Strikes Big milk eggs A B 1 2 Remember Save often. See a link and NT-1002 now code.');
  for (const bad of ['**', '<u', '</', '<span', '~~', '|', '[ ]', '[!']) assert.ok(!s.includes(bad), bad);
});

test('snippet keeps normal punctuation and truncates', () => {
  assert.equal(makeSnippet('well-known e.g. 3 - 2 = 1 (ok)'), 'well-known e.g. 3 - 2 = 1 (ok)');
  assert.equal(makeSnippet('x'.repeat(300)).length, 140);
});

test('a voice recording shows its caption with a microphone in the list preview', () => {
  assert.equal(makeSnippet('Intro\n\n![Team call](media/voice-1.weba)'), 'Intro 🎤 Team call');
});

test('attached documents show a paperclip with the caption or the file name', () => {
  assert.equal(makeSnippet('![Q3 numbers](media/Budget%202026.xlsx)'), '📎 Q3 numbers');
  assert.equal(makeSnippet('![](media/Budget%202026.xlsx)'), '📎 Budget 2026.xlsx');
});

test('a coloured highlight leaves no markup and no stray space in the preview or the search text', () => {
  const md = 'Plan: <mark style="background:#be123c80">maroon text</mark>, <mark>yellow text</mark>, <mark style="background:#4ade8080">green</mark>.';
  assert.equal(makeSnippet(md), 'Plan: maroon text, yellow text, green.');
});
