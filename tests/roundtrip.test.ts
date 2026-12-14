/* Round-trip tests for the Markdown <-> editor-document converter. Run with: npm test */
import { HL_COLORS } from '../src/shared/highlight';
import assert from 'node:assert/strict';
import { canonicalMarkdown, docToMarkdown, headingsOf, markdownToDoc, type PMNode } from '../src/client/richtext';
import { extractLinkIds, internalHref, parseInternalHref } from '../src/shared/links';
import { bookmarkMarker, extractBookmarks } from '../src/shared/bookmarks';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
  } catch (e) {
    console.error(`FAIL: ${name}\n`, e);
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------------------
// Normalisation: two documents that look the same in the editor compare equal
// ---------------------------------------------------------------------------
const markKey = (m: { type: string; attrs?: Record<string, unknown> }) => JSON.stringify([m.type, m.attrs ?? null]);

function normInline(nodes: PMNode[] | undefined): PMNode[] {
  const out: PMNode[] = [];
  for (const n of nodes ?? []) {
    const marks = (n.marks ?? []).map((m) => ({ ...m })).sort((a, b) => markKey(a).localeCompare(markKey(b)));
    const node: PMNode = { ...n, ...(marks.length ? { marks } : {}) };
    if (!marks.length) delete node.marks;
    const prev = out[out.length - 1];
    if (
      node.type === 'text' &&
      prev?.type === 'text' &&
      JSON.stringify(prev.marks ?? []) === JSON.stringify(node.marks ?? [])
    ) {
      prev.text += node.text;
    } else out.push(node);
  }
  return out;
}

const TEXTBLOCKS = new Set(['paragraph', 'heading']);
function norm(n: PMNode): PMNode {
  if (TEXTBLOCKS.has(n.type)) {
    const c = normInline(n.content);
    const o: PMNode = { type: n.type, ...(n.attrs ? { attrs: n.attrs } : {}) };
    if (c.length) o.content = c;
    return o;
  }
  const o: PMNode = { type: n.type };
  if (n.attrs) o.attrs = n.attrs;
  if (n.type === 'codeBlock') {
    if (n.content?.length) o.content = [{ type: 'text', text: n.content.map((c) => c.text).join('') }];
    return o;
  }
  if (n.content) o.content = mergeLists(n.content.map(norm));
  if (n.type === 'section' && o.content && o.content.length > 1) {
    // a blank line kept below a last picture or table is not saved
    const c = o.content;
    const last = c[c.length - 1];
    if (last.type === 'paragraph' && !last.content?.length && c[c.length - 2].type !== 'paragraph') o.content = c.slice(0, -1);
  }
  return o;
}
/** Two neighbouring lists of the same kind are one list once written as Markdown. */
function mergeLists(nodes: PMNode[]): PMNode[] {
  const out: PMNode[] = [];
  for (const n of nodes) {
    const prev = out[out.length - 1];
    if (prev && prev.type === n.type && (n.type === 'bulletList' || n.type === 'orderedList' || n.type === 'taskList')) {
      prev.content = [...(prev.content ?? []), ...(n.content ?? [])];
    } else out.push(n);
  }
  return out;
}
const normDoc = (d: PMNode) => {
  const blocks = [...(d.content ?? [])];
  const blank = (b: PMNode) => b.type === 'paragraph' && !b.content?.length;
  while (blocks.length && blank(blocks[blocks.length - 1])) blocks.pop();
  while (blocks.length && blank(blocks[0])) blocks.shift();
  return JSON.stringify(norm({ type: 'doc', content: blocks }));
};

// ---------------------------------------------------------------------------
// Random documents
// ---------------------------------------------------------------------------
let seed = Number(process.env.SEED ?? 12345);
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
const chance = (p: number) => rnd() < p;
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));

const WORD_CHARS = 'abcXYZ019 *_~=<>[]|\\`#-+.!:()/&"\'';
function word(): string {
  const len = int(1, 7);
  let s = '';
  for (let i = 0; i < len; i++) s += pick(WORD_CHARS);
  s = s.trim();
  if (!s) s = 'w';
  // keep text from accidentally containing things that are *meant* to be parsed (autolinks, span tags)
  return s.replace(/https?/gi, 'ht').replace(/<span /gi, '<spam ');
}
const CODE_CHARS = 'abc XYZ019*_~=<>[]\\#-+.!:()/&"\'';
const codeWord = () => {
  let s = '';
  const len = int(1, 6);
  for (let i = 0; i < len; i++) s += pick(CODE_CHARS);
  return s.trim() || 'c';
};

const FAMILIES = ['serif', 'mono', 'hand', 'carlito', 'tinos', 'handlee', 'jetbrains', 'kalam', 'patrick', 'system'];
const SIZES = [12, 14, 18, 20, 24, 28, 32];
const HREFS = ['https://example.com/a', 'mailto:me@example.com', 'https://x.org/p?q=1&r=2'];

function genMarks(): { type: string; attrs?: Record<string, unknown> }[] {
  const m: { type: string; attrs?: Record<string, unknown> }[] = [];
  if (chance(0.25)) m.push({ type: 'bold' });
  if (chance(0.25)) m.push({ type: 'italic' });
  if (chance(0.12)) m.push({ type: 'strike' });
  if (chance(0.12)) m.push({ type: 'highlight', attrs: { color: pick(HL_COLORS) } });
  if (chance(0.12)) m.push({ type: 'underline' });
  if (chance(0.1)) m.push({ type: 'link', attrs: { href: pick(HREFS) } });
  if (chance(0.12)) {
    m.push({
      type: 'textStyle',
      attrs: { fontFamily: chance(0.6) ? pick(FAMILIES) : null, fontSize: chance(0.6) ? pick(SIZES) : null },
    });
    const a = m[m.length - 1].attrs as { fontFamily: unknown; fontSize: unknown };
    if (!a.fontFamily && !a.fontSize) m.pop();
  }
  return m;
}

function genInline(opts: { br: boolean }): PMNode[] {
  const out: PMNode[] = [];
  const n = int(1, 6);
  let lastWasBreak = true; // never start with a break
  for (let i = 0; i < n; i++) {
    const r = rnd();
    if (r < 0.08 && opts.br && !lastWasBreak && i < n - 1) {
      out.push({ type: 'hardBreak' });
      lastWasBreak = true;
      continue;
    }
    if (r < 0.16) {
      const marks = genMarks();
      out.push({ type: 'noteLink', attrs: { id: `NT-${int(1000, 999999999)}` }, ...(marks.length ? { marks } : {}) });
      lastWasBreak = false;
      continue;
    }
    if (r < 0.2) {
      out.push({ type: 'bookmark', attrs: { id: `BM-${int(1000, 999999999)}`, label: chance(0.7) ? word() : '' } });
      lastWasBreak = false;
      continue;
    }
    if (r < 0.26) {
      const marks = genMarks();
      marks.push({ type: 'code' });
      out.push({ type: 'text', text: codeWord(), marks });
      lastWasBreak = false;
      continue;
    }
    const marks = genMarks();
    out.push({ type: 'text', text: word(), ...(marks.length ? { marks } : {}) });
    lastWasBreak = false;
    if (chance(0.5) && i < n - 1) out.push({ type: 'text', text: ' ' });
  }
  // a trailing break is meaningless
  while (out.length && out[out.length - 1].type === 'hardBreak') out.pop();
  if (out.length && out[out.length - 1].type === 'text' && out[out.length - 1].text === ' ') out.pop();
  return out.length ? out : [{ type: 'text', text: 'x' }];
}

const para = (): PMNode => ({ type: 'paragraph', content: genInline({ br: true }) });

function genBlock(depth: number): PMNode {
  const r = rnd();
  if (r < 0.28) return para();
  if (r < 0.34) return { type: 'paragraph' }; // empty
  if (r < 0.42) return { type: 'heading', attrs: { level: int(1, 6) }, content: genInline({ br: false }) };
  if (r < 0.46) return { type: 'horizontalRule' };
  if (r < 0.52) {
    const lines = Array.from({ length: int(0, 4) }, () => (chance(0.2) ? '' : pick(['  ', '']) + codeWord()));
    const text = lines.join('\n');
    return { type: 'codeBlock', attrs: { language: chance(0.5) ? pick(['js', 'py', 'c++']) : null, name: chance(0.3) ? pick(['ZMM_STOCK_REPORT', 'Report 1', 'a b c']) : '' }, ...(text ? { content: [{ type: 'text', text }] } : {}) };
  }
  if (r < 0.64 && depth < 3) {
    const kind = pick(['bulletList', 'orderedList', 'taskList'] as const);
    const items = Array.from({ length: int(1, 3) }, () => {
      const content: PMNode[] = [chance(0.1) ? { type: 'paragraph' } : para()];
      if (depth < 2) for (let k = int(0, 2); k > 0; k--) content.push(genBlock(depth + 1));
      return kind === 'taskList'
        ? { type: 'taskItem', attrs: { checked: chance(0.5) }, content }
        : { type: 'listItem', content };
    });
    return { type: kind, ...(kind === 'orderedList' ? { attrs: { start: int(1, 12) } } : {}), content: items };
  }
  if (r < 0.72 && depth < 3) {
    return { type: 'blockquote', content: Array.from({ length: int(1, 2) }, () => genBlock(depth + 1)) };
  }
  if (r < 0.8 && depth < 3) {
    const kind = pick(['note', 'tip', 'important', 'warning', 'danger']);
    const inner = Array.from({ length: int(1, 2) }, () => genBlock(depth + 1));
    return { type: 'callout', attrs: { kind, title: chance(0.5) ? word().replace(/^[^\w]+|[^\w]+$/g, '') || 'T' : '' }, content: inner };
  }
  if (r < 0.85 && depth < 3) {
    const inner = Array.from({ length: int(1, 3) }, () => genBlock(depth + 1));
    return { type: 'section', attrs: { title: chance(0.6) ? word().replace(/^[^\w]+|[^\w]+$/g, '') || 'T' : '' }, content: inner };
  }
  if (r < 0.92 && depth < 3) {
    const cols = int(1, 4);
    const align = Array.from({ length: cols }, () => pick([null, 'left', 'center', 'right'] as const));
    const cell = (type: string, k: number): PMNode => ({
      type,
      attrs: { align: align[k] },
      content: [chance(0.15) ? { type: 'paragraph' } : { type: 'paragraph', content: genInline({ br: false }) }],
    });
    const rows = [
      { type: 'tableRow', content: Array.from({ length: cols }, (_, k) => cell('tableHeader', k)) },
      ...Array.from({ length: int(0, 3) }, () => ({ type: 'tableRow', content: Array.from({ length: cols }, (_, k) => cell('tableCell', k)) })),
    ];
    return { type: 'table', content: rows };
  }
  return para();
}

function genDoc(): PMNode {
  const content: PMNode[] = [];
  const n = int(1, 7);
  const listish = (t: string) => t === 'bulletList' || t === 'orderedList' || t === 'taskList';
  for (let i = 0; i < n; i++) {
    const b = genBlock(0);
    const prev = content[content.length - 1];
    if (prev && listish(b.type) && prev.type === b.type) continue;
    content.push(b);
  }
  return { type: 'doc', content };
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------
test('a section is saved as a [!SECTION] box, with nested sections, pictures and a title that comes back exactly', () => {
  const md = [
    '> [!SECTION] OX18 steps',
    '> Step 1',
    '>',
    '> ![Screen 1](media/a.png)',
    '>',
    '> > [!SECTION] Errors',
    '> > ![Err](media/b.png)',
    '>',
    '> ![Screen 2](media/c.png)',
    '',
    'After',
  ].join('\n');
  assert.equal(docToMarkdown(markdownToDoc(md)), md);
  const doc = markdownToDoc(md);
  assert.equal(doc.content?.[0].type, 'section');
  assert.equal(doc.content?.[0].attrs?.title, 'OX18 steps');
  assert.equal(doc.content?.[0].content?.some((c) => c.type === 'section'), true, 'the inner section is a section too');
  assert.equal(docToMarkdown(markdownToDoc('> [!SECTION]')), '> [!SECTION]', 'an empty section with no title');
  assert.equal(headingsOf(markdownToDoc('> [!SECTION] Not a heading\n> text')).length, 0, 'a section title never goes into the table of contents');
});

test('random documents survive Markdown and back, and the text is stable', () => {
  let failures = 0;
  for (let i = 0; i < 4000; i++) {
    const doc = genDoc();
    const md = docToMarkdown(doc);
    const back = markdownToDoc(md);
    // Two neighbouring lists of one kind become a single list once written as text (see mergeLists), so the
    // *first* write may change; the canonical form after that must never move again.
    const md2 = docToMarkdown(back);
    const md3 = docToMarkdown(markdownToDoc(md2));
    const same = normDoc(back) === normDoc(doc);
    if (!same || md3 !== md2) {
      failures++;
      if (failures <= 2) {
        console.error('--- counter-example', i, same ? '(unstable text)' : '(content changed)', '\n' + md.slice(0, 1200));
                const a = normDoc(doc);
        const b = normDoc(back);
        let k = 0;
        while (k < a.length && a[k] === b[k]) k++;
        console.error('--- first difference:\n expected …' + a.slice(Math.max(0, k - 80), k + 120) + '\n got      …' + b.slice(Math.max(0, k - 80), k + 120));
        if (md3 !== md2) {
          let j = 0;
          while (j < md2.length && md2[j] === md3[j]) j++;
          console.error('--- second pass differs at ' + j + ':\n first  …' + JSON.stringify(md2.slice(Math.max(0, j - 60), j + 90)) + '\n second …' + JSON.stringify(md3.slice(Math.max(0, j - 60), j + 90)));
        }
      }
    }
  }
  assert.equal(failures, 0, `${failures} of 4000 random documents did not round-trip`);
});

// ---------------------------------------------------------------------------
// Notes written by earlier milestones must open unchanged
// ---------------------------------------------------------------------------
const LEGACY = `# Project plan

Some **bold**, *italic*, ~~gone~~, <mark>marked</mark> and <u>underlined</u> text with \`code\`.

<span style="font-family:Georgia, 'Times New Roman', serif;font-size:24px">Big serif</span> text.

> [!TIP] Remember
> Save often.

- [ ] first
- [x] done
  - nested item

1. one
2. two

| Name | Qty |
| :--- | ---: |
| Pens | 3 |

> a quote

\`\`\`js
const a = 1;
\`\`\`

---

See >>>NT-1001 and [a link](https://example.com).
`;

test('a legacy note keeps its structure through the editor model', () => {
  const md = canonicalMarkdown(LEGACY);
  assert.equal(canonicalMarkdown(md), md, 'canonical form is stable');
  for (const piece of [
    '# Project plan',
    '**bold**',
    '*italic*',
    '~~gone~~',
    '<mark style="background:#facc1580">marked</mark>',
    '<u>underlined</u>',
    '`code`',
    "<span style=\"font-family:Georgia, 'Times New Roman', serif;font-size:24px\">Big serif</span>",
    '> [!TIP] Remember\n> Save often.',
    '- [ ] first',
    '- [x] done\n  - nested item',
    '1. one\n2. two',
    '| Name | Qty |\n| :--- | ---: |\n| Pens | 3 |',
    '> a quote',
    '```js\nconst a = 1;\n```',
    '---',
    '>>>NT-1001',
    '[a link](https://example.com)',
  ]) {
    assert.ok(md.includes(piece), `missing: ${piece}\n\n${md}`);
  }
});

test('links between notes are still found by the server-side link index', () => {
  const md = canonicalMarkdown('Go to >>>NT-1001, then >>>AB-7 and `>>>NT-5` (code is ignored).');
  assert.deepEqual(extractLinkIds(md).sort(), ['AB-7', 'NT-1001']);
});

test('plain notes without any Markdown are unchanged', () => {
  const body = 'Just a plain note.\n\nWith two paragraphs.';
  assert.equal(canonicalMarkdown(body), body);
});

test('empty body gives an empty note, and blank lines at the edges are dropped', () => {
  assert.equal(canonicalMarkdown(''), '');
  assert.equal(canonicalMarkdown('\n\n  \n'), '');
  assert.equal(canonicalMarkdown('\n\nhello\n\n\n'), 'hello');
});

test('extra empty paragraphs in the middle are kept', () => {
  const doc: PMNode = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'a' }] },
      { type: 'paragraph' },
      { type: 'paragraph' },
      { type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
    ],
  };
  const md = docToMarkdown(doc);
  assert.equal(normDoc(markdownToDoc(md)), normDoc(doc));
});

test('characters that look like Markdown are kept as text', () => {
  for (const text of ['1. not a list', '- not a bullet', '# not a heading', '> not a quote', '*stars*', 'a_b_c', '[x](y)', '==eq==', '~~tilde~~', '>>>NT-1001', '| a | b |', '```', '---', '<u>x</u>', '![img](u.png)', '\\*', 'a\\']) {
    const doc: PMNode = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
    const back = markdownToDoc(docToMarkdown(doc));
    assert.equal(normDoc(back), normDoc(doc), `text lost: ${text}\n${docToMarkdown(doc)}`);
  }
});

test('headings are listed in order for the table of contents', () => {
  const heads = headingsOf(markdownToDoc('# One\n\ntext\n\n## Two **bold**\n\n```\n# not a heading\n```\n\n### Three'));
  assert.deepEqual(heads, [
    { level: 1, text: 'One' },
    { level: 2, text: 'Two bold' },
    { level: 3, text: 'Three' },
  ]);
});

test('a bold-italic run next to a plain italic run stays intact', () => {
  const doc: PMNode = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'a', marks: [{ type: 'italic' }] },
          { type: 'text', text: 'b', marks: [{ type: 'bold' }, { type: 'italic' }] },
          { type: 'text', text: 'c', marks: [{ type: 'bold' }] },
        ],
      },
    ],
  };
  assert.equal(normDoc(markdownToDoc(docToMarkdown(doc))), normDoc(doc));
});

test('a note link followed by letters is not swallowed', () => {
  const doc: PMNode = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'noteLink', attrs: { id: 'NT-12' } }, { type: 'text', text: 'abc' }] }],
  };
  assert.equal(normDoc(markdownToDoc(docToMarkdown(doc))), normDoc(doc));
});

test('a bookmark writes as an invisible <a id> marker and survives the round trip', () => {
  const doc: PMNode = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'See the ' }, { type: 'bookmark', attrs: { id: 'BM-1000', label: 'Intro' } }, { type: 'text', text: 'intro.' }] },
    ],
  };
  const md = docToMarkdown(doc);
  assert.ok(md.includes('<a id="BM-1000" data-bm-label="Intro"></a>'), md);
  assert.equal(normDoc(markdownToDoc(md)), normDoc(doc));
});

test('a bookmark with no label, and one followed directly by letters, round-trip cleanly', () => {
  const unlabeled: PMNode = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'bookmark', attrs: { id: 'BM-2', label: '' } }, { type: 'text', text: 'abc' }] }],
  };
  assert.equal(normDoc(markdownToDoc(docToMarkdown(unlabeled))), normDoc(unlabeled));
});

test('a bookmark label with quotes and angle brackets is escaped and comes back unchanged', () => {
  const doc: PMNode = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'bookmark', attrs: { id: 'BM-3', label: `Say "hi" <there> & go` } }] }],
  };
  const md = docToMarkdown(doc);
  assert.ok(!md.includes('"there>'), md); // the raw label must not break out of the attribute
  assert.equal(normDoc(markdownToDoc(md)), normDoc(doc));
});

test('renaming a bookmark changes only its label, never its id, in the written Markdown', () => {
  const makeDoc = (label: string): PMNode => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'bookmark', attrs: { id: 'BM-9', label } }] }],
  });
  const before = docToMarkdown(makeDoc('Old name'));
  const after = docToMarkdown(makeDoc('New name'));
  assert.ok(before.includes('id="BM-9"') && after.includes('id="BM-9"'));
  assert.ok(before.includes('data-bm-label="Old name"'));
  assert.ok(after.includes('data-bm-label="New name"'));
});

test('bookmarks can be found in a note body for workspace-wide discovery', () => {
  const md = [
    'Start.',
    '',
    bookmarkMarker('BM-10', 'Alpha'),
    '',
    '`<a id="BM-99" data-bm-label="ignored"></a>` is code and ignored.',
  ].join('\n');
  assert.deepEqual(extractBookmarks(md), [{ id: 'BM-10', label: 'Alpha' }]);
});

test('a voice recording line becomes an audio block with its caption and writes back unchanged', () => {
  const md = 'Intro\n\n![Meeting notes](media/voice-20261128-193012-k3f9.weba)\n\nAfter';
  const doc = markdownToDoc(md);
  const clip = doc.content!.find((n) => n.type === 'audioClip')!;
  assert.deepEqual(clip.attrs, { file: 'voice-20261128-193012-k3f9.weba', caption: 'Meeting notes' });
  assert.equal(docToMarkdown(doc), md);
  assert.equal(canonicalMarkdown(md), md);
});

test('captions with brackets, backslashes and an empty caption survive the round trip', () => {
  for (const caption of ['', 'a [b] c', 'back\\slash', 'end\\', 'x ] y']) {
    const doc: PMNode = { type: 'doc', content: [{ type: 'audioClip', attrs: { file: 'a.weba', caption } }] };
    const back = markdownToDoc(docToMarkdown(doc));
    assert.deepEqual(back.content![0].attrs, { file: 'a.weba', caption }, JSON.stringify(caption));
  }
});

test('videos and documents become file blocks, pictures sit in a line of text; names with spaces and brackets round-trip', () => {
  const md = '![](media/Clip%201.mp4)\n\n![Shot](media/screenshot-1.png)\n\n![Q3 numbers](media/Budget%202026%20%28final%29.xlsx)';
  const doc = markdownToDoc(md);
  assert.deepEqual(doc.content!.map((n) => [n.type, n.attrs]), [
    ['mediaFile', { file: 'Clip 1.mp4', caption: '' }],
    ['paragraph', undefined],
    ['mediaFile', { file: 'Budget 2026 (final).xlsx', caption: 'Q3 numbers' }],
  ]);
  assert.deepEqual(doc.content![1].content!.map((n) => [n.type, n.attrs]), [['pictureFile', { file: 'screenshot-1.png', caption: 'Shot', width: null, stretch: null, cap: null }]]);
  assert.equal(docToMarkdown(doc), md);
  assert.equal(canonicalMarkdown(md), md);
});

test('pictures in one line stay in one line (a single space between them), Enter-separated ones stay apart', () => {
  const md = '![A](media/a.png) ![B \\[x\\]](media/b.png) ![C](media/c.png)\n\n![D](media/d.png)\n\nText ![E](media/e.png) in a line.';
  const doc = markdownToDoc(md);
  assert.deepEqual(doc.content!.map((n) => [n.type, n.content!.map((c) => c.type)]), [
    ['paragraph', ['pictureFile', 'pictureFile', 'pictureFile']],
    ['paragraph', ['pictureFile']],
    ['paragraph', ['text', 'pictureFile', 'text']],
  ]);
  assert.equal(doc.content![0].content![1].attrs!.caption, 'B [x]');
  assert.equal(docToMarkdown(doc), md);
  assert.equal(canonicalMarkdown(md), md);
  // pictures that touch (nothing between them) are written with one space; extra spaces collapse
  const touching: PMNode = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'pictureFile', attrs: { file: 'a.png', caption: 'A' } }, { type: 'pictureFile', attrs: { file: 'b.png', caption: 'B' } }] }] };
  assert.equal(docToMarkdown(touching), '![A](media/a.png) ![B](media/b.png)');
  assert.equal(docToMarkdown(markdownToDoc('![A](media/a.png)    ![B](media/b.png)')), '![A](media/a.png) ![B](media/b.png)');
  // a line break between two pictures keeps them on two lines of one paragraph
  assert.equal(canonicalMarkdown('![A](media/a.png)\n![B](media/b.png)'), '![A](media/a.png)\n![B](media/b.png)');
});

test('only plain media references become blocks; anything else stays text', () => {
  assert.equal(markdownToDoc('![x](media/..%2Fevil.pdf)').content![0].type, 'paragraph');
  assert.equal(markdownToDoc('![x](media/a%2Fb.pdf)').content![0].type, 'paragraph');
  assert.equal(markdownToDoc('![x](https://example.com/a.png)').content![0].type, 'paragraph');
  assert.equal(markdownToDoc('![x](other/a.png)').content![0].type, 'paragraph');
  assert.equal(markdownToDoc('text ![x](media/a.pdf) inline').content![0].type, 'paragraph');
  const para = markdownToDoc('line one\n![x](media/a.weba)');
  assert.deepEqual(para.content!.map((n) => n.type), ['paragraph', 'audioClip'], 'a file directly under text is still its own block');
});


test('an embed line becomes a player block and writes back unchanged; anything else stays a normal link', () => {
  const md = [
    'Intro',
    '',
    '[cloudsilo.tarkle.tech](https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z "embed 600")',
    '',
    '[www.youtube.com](https://www.youtube.com/embed/dQw4w9WgXcQ?start=90 "embed auto")',
    '',
    '[My short](https://www.youtube.com/embed/abcdefghijk "embed tall")',
    '',
    'After',
  ].join('\n');
  const doc = markdownToDoc(md);
  assert.deepEqual(doc.content!.filter((n) => n.type === 'embed').map((n) => n.attrs), [
    { src: 'https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z', height: 600, width: 'full', caption: 'cloudsilo.tarkle.tech' },
    { src: 'https://www.youtube.com/embed/dQw4w9WgXcQ?start=90', height: 'auto', width: 'full', caption: 'www.youtube.com' },
    { src: 'https://www.youtube.com/embed/abcdefghijk', height: 'tall', width: 'full', caption: 'My short' },
  ]);
  assert.equal(docToMarkdown(doc), md);
  assert.equal(canonicalMarkdown(md), md);
  // not embeds: http, no marker, inside text, a bad height (falls back to Medium), another title
  assert.equal(markdownToDoc('[x](http://a.example.com/v "embed 600")').content![0].type, 'paragraph');
  assert.equal(markdownToDoc('[x](https://a.example.com/v)').content![0].type, 'paragraph');
  assert.equal(markdownToDoc('see [x](https://a.example.com/v "embed 600") here').content![0].type, 'paragraph');
  assert.equal(markdownToDoc('[x](https://a.example.com/v "embed 99999")').content![0].attrs!.height, 600);
  assert.equal(markdownToDoc('[x](https://a.example.com/v "embedded")').content![0].type, 'paragraph');
  // a caption with brackets, and an address with brackets, survive
  const odd: PMNode = { type: 'doc', content: [{ type: 'embed', attrs: { src: 'https://a.example.com/v(1)?q="x"', height: 420, width: 'full', caption: 'a [b] c' } }] };
  const back = markdownToDoc(docToMarkdown(odd));
  assert.deepEqual(back.content![0].attrs, { src: 'https://a.example.com/v%281%29?q=%22x%22', height: 420, width: 'full', caption: 'a [b] c' });
  // an empty caption is written as the site's name (a readable link in any app)
  const blank: PMNode = { type: 'doc', content: [{ type: 'embed', attrs: { src: 'https://www.youtube.com/embed/abcdefghijk', height: 'auto', width: 'full', caption: '  ' } }] };
  assert.equal(docToMarkdown(blank), '[www.youtube.com](https://www.youtube.com/embed/abcdefghijk "embed auto")');
  // widths: written only when not the whole note; ¾, ½ and pixels survive; a bad width falls back to the whole note
  const widths = ['[a](https://a.example.com/1 "embed auto w50%")', '[b](https://a.example.com/2 "embed 600 w75%")', '[c](https://a.example.com/3 "embed 400 w640")'].join('\n\n');
  assert.deepEqual(markdownToDoc(widths).content!.map((n) => n.attrs!.width), ['50%', '75%', 640]);
  assert.equal(docToMarkdown(markdownToDoc(widths)), widths);
  assert.equal(markdownToDoc('[d](https://a.example.com/4 "embed 400 w99999")').content![0].attrs!.width, 'full');
  assert.equal(markdownToDoc('[d](https://a.example.com/4 "embed 400 w10")').content![0].attrs!.width, 'full');
});

test('paragraph alignment and line spacing survive Markdown and back', () => {
  const md = [
    '<span style="text-align:center;line-height:2"></span>Centered double',
    '',
    '## <span style="text-align:right"></span>Right heading',
    '',
    '<span style="line-height:1.5"></span>',
    '',
    'Plain paragraph',
  ].join('\n');
  const doc = markdownToDoc(md);
  const first = doc.content![0];
  assert.equal(first.attrs?.textAlign, 'center');
  assert.equal(first.attrs?.lineHeight, 2);
  assert.equal(doc.content![1].attrs?.textAlign, 'right');
  assert.equal(docToMarkdown(doc), md);
  assert.equal(docToMarkdown(markdownToDoc(docToMarkdown(doc))), md);
});

test('a note without alignment markers has none in its Markdown', () => {
  const md = '# Title\n\nText';
  assert.equal(docToMarkdown(markdownToDoc(md)), md);
});

test('custom line spacing like 1.12 or 0.78 is kept; nonsense values are ignored', () => {
  const md = '<span style="line-height:1.12"></span>One\n\n<span style="line-height:0.78"></span>Two';
  assert.equal(docToMarkdown(markdownToDoc(md)), md);
  const bad = '<span style="line-height:9"></span>Three';
  assert.equal(markdownToDoc(bad).content![0].attrs?.lineHeight ?? null, null);
});

test('any font size from 6 to 96 px is kept; sizes outside are ignored', () => {
  for (const px of [8, 10, 11, 72, 96]) {
    const md = `<span style="font-size:${px}px">text</span> after`;
    assert.equal(docToMarkdown(markdownToDoc(md)), md);
  }
  assert.equal(docToMarkdown(markdownToDoc('<span style="font-size:200px">big</span>')).includes('font-size'), false);
});

test('internal links (note / note+bookmark / this-note bookmark) are parsed, built and survive Markdown', () => {
  assert.deepEqual(parseInternalHref('note:NT-1008'), { note: 'NT-1008', bookmark: null });
  assert.deepEqual(parseInternalHref('note:NT-1008#BM-2000'), { note: 'NT-1008', bookmark: 'BM-2000' });
  assert.deepEqual(parseInternalHref('#BM-2000'), { note: null, bookmark: 'BM-2000' });
  for (const bad of ['note:', 'note:NT-1#', '#intro', 'note:NT-1 x', 'javascript:alert(1)', 'https://x.y/#BM-1', 'note:NT-1#BM-2#BM-3']) {
    assert.equal(parseInternalHref(bad), null, bad);
  }
  for (const t of [{ note: 'NT-1008', bookmark: null }, { note: 'NT-1008', bookmark: 'BM-2000' }, { note: null, bookmark: 'BM-2000' }]) {
    assert.deepEqual(parseInternalHref(internalHref(t)), t);
  }
  const md = 'See [this note](note:NT-1008) and [the intro](note:NT-1009#BM-2000) and [up here](#BM-2000).';
  assert.equal(docToMarkdown(markdownToDoc(md)), md);
  const links = markdownToDoc(md).content![0].content!.filter((n) => n.marks?.some((m) => m.type === 'link'));
  assert.equal(links.length, 3, 'all three become link marks');
});

test('Backlinks see internal links: >>> chips and note: hyperlinks both count; self and code are ignored', () => {
  const md = ['[a](note:NT-1008) [b](note:NT-1009#BM-2000) [c](#BM-1) >>>NT-1001', '`[x](note:NT-5)`', '```', '[y](note:NT-6)', '```', '[self](note:NT-1)'].join('\n');
  assert.deepEqual(extractLinkIds(md, 'NT-1').sort(), ['NT-1001', 'NT-1008', 'NT-1009']);
});

test('a picture can sit inside a table cell and keeps a "|" in its caption', () => {
  const md = '| A | B |\n| --- | --- |\n| ![x \\| y](media/a.png) | text |';
  const doc = markdownToDoc(md);
  const cell = doc.content![0].content![1].content![0];
  assert.equal(cell.content![0].content![0].type, 'pictureFile');
  assert.equal(cell.content![0].content![0].attrs!.caption, 'x | y');
  assert.equal(docToMarkdown(doc), md);
});

test('a picture can have a width in % of the line; it is written as the markdown title and bad values are ignored', () => {
  const md = '![A](media/a.png "width=40%") ![B](media/b.png "width=60%")\n\n![C](media/c.png)';
  const doc = markdownToDoc(md);
  assert.deepEqual(doc.content![0].content!.map((n) => n.attrs!.width), [40, 60]);
  assert.equal(doc.content![1].content![0].attrs!.width, null);
  assert.equal(docToMarkdown(doc), md);
  assert.equal(canonicalMarkdown(md), md);
  // out of range or another kind of title: the picture is still a picture, with no width
  const odd = markdownToDoc('![A](media/a.png "width=5%") ![B](media/b.png "width=150%") ![C](media/c.png "hello")');
  assert.deepEqual(odd.content![0].content!.map((n) => [n.type, n.attrs!.width]), [['pictureFile', null], ['pictureFile', null], ['pictureFile', null]]);
  assert.equal(docToMarkdown(odd), '![A](media/a.png) ![B](media/b.png) ![C](media/c.png)');
});

test('a picture can also be stretched (its height changes on its own); it needs a width and bad values are ignored', () => {
  const md = '![A](media/a.png "width=40% stretch=130%") ![B](media/b.png "width=50% stretch=60%")';
  const doc = markdownToDoc(md);
  assert.deepEqual(doc.content![0].content!.map((n) => [n.attrs!.width, n.attrs!.stretch]), [[40, 130], [50, 60]]);
  assert.equal(docToMarkdown(doc), md);
  assert.equal(canonicalMarkdown(md), md);
  // 100 % is no stretch; out of range, or a stretch without a width, is dropped
  const odd = markdownToDoc('![A](media/a.png "width=40% stretch=100%") ![B](media/b.png "width=40% stretch=900%") ![C](media/c.png "stretch=150%")');
  assert.deepEqual(odd.content![0].content!.map((n) => [n.attrs!.width, n.attrs!.stretch]), [[40, null], [40, null], [null, null]]);
  assert.equal(docToMarkdown(odd), '![A](media/a.png "width=40%") ![B](media/b.png "width=40%") ![C](media/c.png)');
});

test('a picture caption can have its own alignment and styles for the whole caption; they are written after the width', () => {
  const md = '![A](media/a.png "width=40% stretch=130% caption=center,bold,italic") ![B](media/b.png "caption=right,underline,strike") ![C](media/c.png "width=50%")';
  const doc = markdownToDoc(md);
  assert.deepEqual(doc.content![0].content!.map((n) => [n.attrs!.width, n.attrs!.stretch, n.attrs!.cap]), [[40, 130, 'center,bold,italic'], [null, null, 'right,underline,strike'], [50, null, null]]);
  assert.equal(docToMarkdown(doc), md);
  assert.equal(canonicalMarkdown(md), md);
  // another order of the words is written in the one order; unknown, repeated or two alignments void the whole title
  assert.equal(docToMarkdown(markdownToDoc('![A](media/a.png "caption=strike,bold,left")')), '![A](media/a.png "caption=left,bold,strike")');
  for (const bad of ['caption=wavy', 'caption=left,right', 'caption=bold,bold', 'caption=', 'width=40% hello', 'caption=bold width=40%x']) {
    const d = markdownToDoc(`![A](media/a.png "${bad}")`);
    assert.deepEqual([d.content![0].content![0].attrs!.width, d.content![0].content![0].attrs!.cap], [null, null], bad);
  }
});

console.log(`${passed} round-trip tests passed`);
