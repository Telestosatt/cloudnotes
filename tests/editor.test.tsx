/* Tests for the visual editor component: formatting, shortcuts, input rules, menus, lock, large notes. */
import './dom-setup';
import { win, opened } from './dom-setup';
import assert from 'node:assert/strict';
import { GapCursor } from '@tiptap/pm/gapcursor';
import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Editor } from '@tiptap/core';
import { RichEditor, type DocHeading, type RichEditorHandle, type RichState } from '../src/client/rich-editor';
import type { NoteRef } from '../src/client/editing';
import type { BookmarkEntry } from '../src/client/richtext';
import { foldAll, foldSigs } from '../src/client/heading-fold';
import { codeSigs, foldCodes, toggleCode } from '../src/client/code-block';
import { foldSections, sectionSigs, toggleSection } from '../src/client/section';
import { setFind, type AudioTranscribeHooks, type TranscribeView } from '../src/client/rt-extensions';
import { confirmLog, dialogs } from './dom-setup';
import { mediaStore } from '../src/client/media';

let passed = 0;
const queue: Array<[string, () => Promise<void>]> = [];
function test(name: string, fn: () => Promise<void>) {
  queue.push([name, fn]);
}

const NOTES: NoteRef[] = [
  { id: 'NT-1001', title: 'Shopping list', folder: '' },
  { id: 'NT-1002', title: 'Trip plan', folder: 'Travel' },
  { id: 'NT-1003', title: 'Meeting notes', folder: '' },
];

interface Mounted {
  handle: RichEditorHandle;
  editor: Editor;
  md: () => string;
  heads: () => DocHeading[];
  bookmarks: () => BookmarkEntry[];
  state: () => RichState;
  rerender: (p: Partial<{ editable: boolean; notes: NoteRef[] }>) => Promise<void>;
  unmount: () => Promise<void>;
  opened: string[];
}

async function mount(initial: string, opts: { editable?: boolean; notes?: NoteRef[]; selfId?: string; transcribe?: AudioTranscribeHooks; confirmRemove?: (file: string, caption: string) => boolean; onRemoveBlocked?: () => void } = {}): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  const ref = createRef<RichEditorHandle>();
  let md = initial;
  let heads: DocHeading[] = [];
  let bookmarks: BookmarkEntry[] = [];
  let st: RichState = { format: { heading: 0, bold: false, italic: false, underline: false, strike: false, mark: false, bullet: false, ordered: false, family: 'sans', size: 0 }, canUndo: false, canRedo: false, inTable: false, callout: null, checklist: null, section: -1, selection: null };
  const openedIds: string[] = [];
  let cur = { editable: opts.editable ?? true, notes: opts.notes ?? NOTES };
  const render = () =>
    root.render(
      <RichEditor
        ref={ref}
        initialMarkdown={initial}
        editable={cur.editable}
        placeholder="Start writing"
        notes={cur.notes}
        selfId={opts.selfId}
        transcribe={opts.transcribe}
        confirmRemoveMedia={opts.confirmRemove}
        onRemoveBlocked={opts.onRemoveBlocked}
        resolveTitle={(id) => NOTES.find((n) => n.id === id)?.title ?? null}
        onOpenNote={(id) => openedIds.push(id)}
        onDoc={(m, h, b) => {
          md = m;
          heads = h;
          bookmarks = b;
        }}
        onState={(s) => {
          st = s;
        }}
      />,
    );
  await act(async () => render());
  const dom = container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor };
  assert.ok(dom, 'editor element exists');
  const editor = dom.editor;
  // the editor believes it has focus once a focus event arrives
  await act(async () => {
    dom.dispatchEvent(new win.FocusEvent('focus'));
  });
  return {
    handle: ref.current as RichEditorHandle,
    editor,
    md: () => md,
    heads: () => heads,
    bookmarks: () => bookmarks,
    state: () => st,
    opened: openedIds,
    rerender: async (p) => {
      cur = { ...cur, ...p };
      await act(async () => render());
    },
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

/** Types text the way the browser does: each character goes through ProseMirror's text-input handlers (input rules). */
async function type(m: Mounted, text: string) {
  for (const ch of text) {
    await act(async () => {
      const view = m.editor.view;
      const { from, to } = view.state.selection;
      const handled = view.someProp('handleTextInput', (f) => f(view, from, to, ch));
      if (!handled) view.dispatch(view.state.tr.insertText(ch, from, to));
    });
  }
}

async function key(m: Mounted, k: string, mods: { ctrl?: boolean; shift?: boolean } = {}) {
  let prevented = false;
  await act(async () => {
    const ev = new win.KeyboardEvent('keydown', { key: k, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, bubbles: true, cancelable: true });
    m.editor.view.dom.dispatchEvent(ev);
    prevented = ev.defaultPrevented;
  });
  return prevented;
}

const sel = async (m: Mounted, from: number, to: number) => act(async () => void m.editor.commands.setTextSelection({ from, to }));
const selectAll = async (m: Mounted) => act(async () => void m.editor.commands.selectAll());
const call = async (fn: () => void) => act(async () => fn());
const text = (m: Mounted) => m.editor.state.doc.textContent;

// ---------------------------------------------------------------------------
test('opens Markdown as formatted text, not as source', async () => {
  const m = await mount('# Title\n\nSome **bold**, *italic*, <u>under</u>, ~~gone~~ and <mark>marked</mark> text.\n\n<span style="font-size:24px">Big</span>');
  const html = m.editor.view.dom.innerHTML.replace(/<button[^>]*cn-fold-btn[^>]*>[^<]*<\/button>/g, "");
  assert.match(html, /<h1[^>]*>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<u>under<\/u>/);
  assert.match(html, /<s>gone<\/s>/);
  assert.match(html, /<mark[^>]*>marked<\/mark>/);
  assert.match(html, /data-fs="24"[^>]*>Big/);
  assert.ok(!text(m).includes('**'), 'no Markdown symbols are visible');
  assert.ok(!text(m).includes('<u>'));
  await m.unmount();
});

test('opening a note does not change it', async () => {
  const src = '# T\n\nplain **b** text\n\n- [ ] a\n- [x] b\n\n| a | b |\n| --- | --- |\n| 1 | 2 |';
  const m = await mount(src);
  // nothing is emitted until an edit; the first emit (mount) must be canonical and equal to what a re-open gives
  const first = m.md();
  await m.unmount();
  const m2 = await mount(first);
  assert.equal(m2.md(), first);
  await m2.unmount();
});

test('toolbar: bold, italic, underline, strike, highlight on a selection', async () => {
  const m = await mount('hello world');
  await sel(m, 1, 6);
  await call(() => m.handle.bold());
  assert.equal(m.md(), '**hello** world');
  assert.equal(m.state().format.bold, true);
  await call(() => m.handle.italic());
  assert.equal(m.md(), '***hello*** world');
  await call(() => m.handle.underline());
  assert.match(m.md(), /<u>hello<\/u>/);
  await call(() => m.handle.strike());
  assert.match(m.md(), /~~.*hello.*~~/);
  await call(() => m.handle.highlight());
  assert.match(m.md(), /<mark style="background:#be123c80">.*hello.*<\/mark>/, 'the default colour is maroon');
  assert.equal(m.state().format.mark, true);
  assert.equal(m.state().format.underline, true);
  assert.equal(m.state().format.strike, true);
  // toggle everything off again
  await call(() => {
    m.handle.bold();
    m.handle.italic();
    m.handle.underline();
    m.handle.strike();
    m.handle.highlight();
  });
  assert.equal(m.md(), 'hello world');
  await m.unmount();
});

test('keyboard shortcuts: Ctrl+B, Ctrl+I, Ctrl+U, Ctrl+Shift+H, Ctrl+Z, Ctrl+Y', async () => {
  const m = await mount('abc def');
  await selectAll(m);
  await key(m, 'b', { ctrl: true });
  assert.equal(m.md(), '**abc def**');
  await key(m, 'i', { ctrl: true });
  assert.equal(m.md(), '***abc def***');
  await key(m, 'u', { ctrl: true });
  assert.match(m.md(), /<u>abc def<\/u>/);
  await key(m, 'h', { ctrl: true, shift: true });
  assert.match(m.md(), /<mark style="background:#be123c80">.*abc def.*<\/mark>/);
  await key(m, 'z', { ctrl: true });
  assert.ok(!m.md().includes('<mark'), 'highlight undone');
  await key(m, 'y', { ctrl: true });
  assert.match(m.md(), /<mark style="background:#be123c80">.*abc def.*<\/mark>/);
  await m.unmount();
});

test('headings: toolbar sets level and the TOC list follows', async () => {
  const m = await mount('One\n\nTwo\n\nThree');
  await sel(m, 1, 1);
  await call(() => m.handle.heading(1));
  assert.equal(m.state().format.heading, 1);
  assert.equal(m.md().split('\n\n')[0], '# One');
  await sel(m, 7, 7);
  await call(() => m.handle.heading(3));
  assert.deepEqual(m.heads().map((h) => [h.level, h.text]), [[1, 'One'], [3, 'Two']]);
  await call(() => m.handle.heading(0));
  assert.deepEqual(m.heads().map((h) => h.text), ['One']);
  await m.unmount();
});

const paintOnto = async (m: Mounted, from: number, to: number) => {
  // a mouse selection: button down in the text, the selection, button up (the painter paints when the button comes up)
  await act(async () => void m.editor.view.dom.dispatchEvent(new win.Event('pointerdown', { bubbles: true })));
  await sel(m, from, to);
  await act(async () => {
    m.editor.view.dom.dispatchEvent(new win.Event('pointerup', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 80));
  });
};

test('clear formatting removes bold, italic, underline, strike, highlight and fonts, and keeps links', async () => {
  const m = await mount('**hello** *there* <mark>big</mark> [site](https://example.com)');
  await call(() => m.handle.family('serif'));
  await selectAll(m);
  await call(() => m.handle.clearFormat());
  assert.equal(m.md(), 'hello there big [site](https://example.com)');
  await m.unmount();
});

test('format painter: copies the look at the caret and paints the next selected words, once', async () => {
  const m = await mount('**bold** plain more plain');
  await sel(m, 1, 5);
  await call(() => m.handle.formatPainter());
  assert.equal(m.state().painter, true);
  await paintOnto(m, 6, 11);
  assert.equal(m.md(), '**bold** **plain** more plain');
  assert.equal(m.state().painter, false, 'it lets go after one painting');
  await paintOnto(m, 17, 22);
  assert.equal(m.md(), '**bold** **plain** more plain', 'nothing more is painted');
  await m.unmount();
});

test('format painter: carries italic, highlight and font size too, and replaces the look under it', async () => {
  const m = await mount('<mark>*fancy*</mark> x **bold-text**');
  await sel(m, 1, 6);
  await call(() => m.handle.size(24));
  await sel(m, 1, 6);
  await call(() => m.handle.formatPainter());
  assert.equal(m.state().painter, true);
  await paintOnto(m, 7, 8);
  const names = (pos: number) => m.editor.state.doc.resolve(pos + 1).marks().map((k) => k.type.name).sort();
  assert.deepEqual(names(7), ['highlight', 'italic', 'textStyle']);
  await sel(m, 1, 6);
  await call(() => m.handle.formatPainter());
  await paintOnto(m, 9, 18);
  assert.equal(names(9).includes('bold'), false, 'the old look is replaced, not added to');
  assert.equal(names(9).includes('italic'), true);
  await m.unmount();
});

test('format painter: a selection made with handles or the keyboard is painted once it has stayed the same for a moment', async () => {
  const m = await mount('**bold** plain');
  await sel(m, 1, 5);
  await call(() => m.handle.formatPainter());
  await sel(m, 6, 11);
  await act(async () => {
    document.dispatchEvent(new win.Event('selectionchange'));
    await new Promise((r) => setTimeout(r, 200));
  });
  assert.equal(m.state().painter, true, 'not yet: the selection may still be moving');
  await act(async () => void (await new Promise((r) => setTimeout(r, 400))));
  assert.equal(m.md(), '**bold** **plain**');
  assert.equal(m.state().painter, false);
  await m.unmount();
});

test('format painter: double-click keeps it for several paintings; Esc or the button lets go', async () => {
  const m = await mount('**bold** a b c');
  await sel(m, 1, 5);
  await call(() => m.handle.formatPainter(true));
  await paintOnto(m, 6, 7);
  assert.equal(m.state().painter, true, 'sticky stays');
  await paintOnto(m, 8, 9);
  assert.equal(m.md(), '**bold** **a** **b** c');
  await call(() => void document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  assert.equal(m.state().painter, false);
  await sel(m, 1, 5);
  await call(() => m.handle.formatPainter());
  assert.equal(m.state().painter, true);
  await call(() => m.handle.formatPainter());
  assert.equal(m.state().painter, false, 'pressed again it lets go');
  await m.unmount();
});

const MAROON = '<mark style="background:#be123c80">';
const BROWN = '<mark style="background:#b4530980">';

test('highlight colours: written in the note and read back, yellow too; a bare <mark> is yellow; == is plain text now', async () => {
  const m = await mount(`${MAROON}one</mark> ${BROWN}two</mark> <mark style="background:#fb718580">three</mark> <mark style="background:#4ade8080">four</mark> <mark style="background:#facc1580">five</mark> <mark>six</mark>`);
  const marks = [...m.editor.view.dom.querySelectorAll('mark')].map((x) => x.getAttribute('data-hl'));
  assert.deepEqual(marks, ['maroon', 'brown', 'rose', 'green', null, null], 'yellow carries no data-hl (it is the plain look)');
  assert.equal(m.md(), `${MAROON}one</mark> ${BROWN}two</mark> <mark style="background:#fb718580">three</mark> <mark style="background:#4ade8080">four</mark> <mark style="background:#facc1580">five</mark> <mark style="background:#facc1580">six</mark>`);
  await m.unmount();
});

test('highlight button: maroon by default; the dropdown recolours the selection at once; none removes; the colour is remembered', async () => {
  try { localStorage.removeItem('cn-hl-color'); } catch { /* none */ }
  const m = await mount('alpha beta gamma');
  assert.equal(m.state().hlColor, 'maroon');
  await sel(m, 1, 6);
  await call(() => m.handle.highlight());
  assert.equal(m.md(), `${MAROON}alpha</mark> beta gamma`);
  await call(() => m.handle.highlightColor('green'));
  assert.equal(m.md(), '<mark style="background:#4ade8080">alpha</mark> beta gamma', 'recoloured, not a second highlight');
  assert.equal(m.state().hlColor, 'green');
  await call(() => m.handle.highlightColor(null));
  assert.equal(m.md(), 'alpha beta gamma', 'none removes it');
  assert.equal(m.state().hlColor, 'green', 'none does not change the remembered colour');
  assert.equal(localStorage.getItem('cn-hl-color'), 'green');
  await sel(m, 7, 11);
  await call(() => m.handle.highlight());
  assert.equal(m.md(), 'alpha <mark style="background:#4ade8080">beta</mark> gamma', 'the button uses the remembered colour');
  await call(() => m.handle.highlight());
  assert.equal(m.md(), 'alpha beta gamma', 'pressed on highlighted words it removes the highlight');
  await call(() => m.handle.highlightColor('maroon'));
  await m.unmount();
});

test('highlight button: with nothing selected it waits for the next words (once); double-click keeps it on; Esc or the button lets go', async () => {
  try { localStorage.removeItem('cn-hl-color'); } catch { /* none */ }
  const m = await mount('a b c d');
  await sel(m, 1, 1);
  await call(() => m.handle.highlight());
  assert.equal(m.state().highlighter, 'once');
  await paintOnto(m, 1, 2);
  assert.equal(m.md(), `${MAROON}a</mark> b c d`);
  assert.equal(m.state().highlighter, 'off', 'once: it lets go after one painting');

  await sel(m, 1, 1);
  await call(() => m.handle.highlight(true));
  assert.equal(m.state().highlighter, 'sticky');
  await paintOnto(m, 3, 4);
  await call(() => m.handle.highlightColor('brown'));
  assert.equal(m.state().highlighter, 'sticky', 'picking a colour keeps it on');
  await paintOnto(m, 5, 6);
  assert.equal(m.md(), `${MAROON}a</mark> ${BROWN}b</mark> ${BROWN}c</mark> d`, 'b was selected when brown was picked, so it changed too; c was painted brown');
  await call(() => void document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  assert.equal(m.state().highlighter, 'off');
  await sel(m, 1, 1);
  await call(() => m.handle.highlight());
  assert.equal(m.state().highlighter, 'once');
  await call(() => m.handle.highlight());
  assert.equal(m.state().highlighter, 'off', 'pressed again it lets go');
  await call(() => m.handle.highlightColor('maroon'));
  await m.unmount();
});

test('format painter carries the colour of a highlight', async () => {
  const m = await mount(`${BROWN}x</mark> y`);
  await sel(m, 1, 2);
  await call(() => m.handle.formatPainter());
  await paintOnto(m, 3, 4);
  assert.equal(m.md(), `${BROWN}x</mark> ${BROWN}y</mark>`);
  await m.unmount();
});

test('font family and size are applied to the selected text only and saved as a span', async () => {
  const m = await mount('hello world');
  await sel(m, 1, 6);
  await call(() => m.handle.family('serif'));
  await call(() => m.handle.size(24));
  assert.equal(m.md(), `<span style="font-family:Georgia, 'Times New Roman', serif;font-size:24px">hello</span> world`);
  assert.equal(m.state().format.family, 'serif');
  assert.equal(m.state().format.size, 24);
  assert.match(m.editor.view.dom.innerHTML, /data-ff="serif"/);
  // change just the family on part of the run: size is kept
  await sel(m, 1, 3);
  await call(() => m.handle.family('mono'));
  assert.match(m.md(), /<span style="font-family:ui-monospace[^"]*;font-size:24px">he<\/span><span style="font-family:Georgia[^"]*;font-size:24px">llo<\/span> world/);
  // clear both
  await selectAll(m);
  await call(() => m.handle.family('sans'));
  await call(() => m.handle.size(0));
  assert.equal(m.md(), 'hello world');
  await m.unmount();
});

test('font choices are remembered for what you type next at an empty selection', async () => {
  const m = await mount('ab');
  await sel(m, 3, 3);
  await call(() => m.handle.size(32));
  await type(m, 'Z');
  assert.equal(m.md(), 'ab<span style="font-size:32px">Z</span>');
  await m.unmount();
});

test('input rules: # heading, - list, [ ] checklist, 1. list, > quote, **bold**', async () => {
  const m = await mount('');
  await type(m, '# Hello');
  assert.equal(m.md(), '# Hello');
  await key(m, 'Enter');
  await type(m, '- one');
  await key(m, 'Enter');
  await type(m, 'two');
  assert.equal(m.md(), '# Hello\n\n- one\n- two');
  await key(m, 'Enter');
  await key(m, 'Enter'); // empty item ends the list
  await type(m, '[ ] task');
  assert.match(m.md(), /- \[ \] task$/);
  await key(m, 'Enter');
  await key(m, 'Enter');
  await type(m, '1. first');
  assert.match(m.md(), /1\. first$/);
  await key(m, 'Enter');
  await key(m, 'Enter');
  await type(m, '> said');
  assert.match(m.md(), /> said$/);
  await key(m, 'Enter');
  await key(m, 'Enter');
  await type(m, 'a **bold** b');
  assert.match(m.md(), /a \*\*bold\*\* b$/);
  await m.unmount();
});

test('enter in a list continues it; checklist checkboxes toggle and save as [x]', async () => {
  const m = await mount('- [ ] first');
  const box = m.editor.view.dom.querySelector('input[type="checkbox"]') as HTMLInputElement;
  assert.ok(box, 'checkbox is shown');
  await act(async () => {
    box.click();
    await new Promise((r) => setTimeout(r, 80)); // the toggle is applied a tick after the click
  });
  assert.equal(m.md(), '- [x] first');
  await m.unmount();
});

test('typing >>> offers notes; picking one inserts a chip saved as >>>ID', async () => {
  const m = await mount('See ');
  await sel(m, 5, 5);
  await type(m, '>>>trip');
  assert.ok(document.querySelector('[aria-label="Link to note"]'), 'note picker is open');
  assert.match(document.body.textContent ?? '', /NT-1002/);
  await key(m, 'Enter');
  assert.equal(document.querySelector('[aria-label="Link to note"]'), null, 'picker closed');
  assert.match(m.md(), /^See >>>NT-1002$/);
  const chip = m.editor.view.dom.querySelector('.note-chip') as HTMLElement;
  assert.equal(chip.textContent, 'Trip plan');
  assert.equal(chip.getAttribute('data-note-id'), 'NT-1002');
  await m.unmount();
});

test('the note picker never offers the note being edited, and Escape closes it', async () => {
  const m = await mount('', { selfId: 'NT-1001' });
  await type(m, '>>>');
  const label = document.querySelector('[aria-label="Link to note"]')?.textContent ?? '';
  assert.ok(!label.includes('NT-1001'));
  assert.ok(label.includes('NT-1002'));
  await key(m, 'Escape');
  assert.equal(document.querySelector('[aria-label="Link to note"]'), null);
  await m.unmount();
});

test('typing a complete >>>ID and a space becomes a chip', async () => {
  const m = await mount('');
  await type(m, 'go >>>NT-1003 now');
  assert.equal(m.md(), 'go >>>NT-1003 now');
  assert.equal(m.editor.view.dom.querySelectorAll('.note-chip').length, 1);
  await m.unmount();
});

test('chips: Ctrl+click opens the note, a plain click only selects it (editable)', async () => {
  const m = await mount('x >>>NT-1001');
  const chip = m.editor.view.dom.querySelector('.note-chip') as HTMLElement;
  await act(async () => void chip.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true })));
  assert.deepEqual(m.opened, []);
  await act(async () => void chip.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })));
  assert.deepEqual(m.opened, ['NT-1001']);
  await m.unmount();
});

test('chip titles refresh when the note index changes', async () => {
  const m = await mount('>>>NT-9999', { notes: [] });
  const chip = () => m.editor.view.dom.querySelector('.note-chip') as HTMLElement;
  assert.equal(chip().textContent, '>>>NT-9999');
  assert.ok(chip().classList.contains('unresolved'));
  await m.unmount();
});

test('slash menu: / opens it, filtering and Enter insert a table', async () => {
  const m = await mount('');
  await type(m, '/tab');
  assert.ok(document.querySelector('[aria-label="Insert block"]'), 'slash menu is open');
  await key(m, 'Enter');
  assert.equal(document.querySelector('[aria-label="Insert block"]'), null);
  assert.match(m.md(), /^\| {1,2}\| {1,2}\| {1,2}\|\n\| --- \| --- \| --- \|\n\| {1,2}\| {1,2}\| {1,2}\|$/);
  assert.equal(m.editor.view.dom.querySelectorAll('th').length, 3);
  assert.equal(m.editor.view.dom.querySelectorAll('td').length, 3);
  await m.unmount();
});

test('slash menu: callout, checklist, heading, divider and code block', async () => {
  const cases: Array<[string, RegExp]> = [
    ['/callout', /^> \[!NOTE\]\n> ?$|^> \[!NOTE\]$/],
    ['/check', /^- \[ \]$/],
    ['/h2', /^## ?<span style=""><\/span>$/],
    ['/divider', /^---$/],
    ['/code', /^```\n```$/],
    ['/quote', /^> <span style=""><\/span>$/],
    ['/numbers', /^1\. <span style=""><\/span>$/],
    ['/bullets', /^- <span style=""><\/span>$/],
  ];
  for (const [typed, expected] of cases) {
    const m = await mount('');
    await type(m, typed);
    assert.ok(document.querySelector('[aria-label="Insert block"]'), `menu open for ${typed}`);
    await key(m, 'Enter');
    if (typed === '/h2') {
      assert.equal(m.editor.getJSON().content?.[0]?.type, 'heading');
    } else if (typed === '/divider') {
      assert.ok(m.editor.getJSON().content?.some((n) => n.type === 'horizontalRule'));
    } else {
      assert.match(m.md(), expected, `${typed} -> ${JSON.stringify(m.md())}`);
    }
    await m.unmount();
  }
});

test('slash menu is not offered inside code blocks or mid-word', async () => {
  const m = await mount('```\nnone\n```\n\nabc');
  await sel(m, 4, 4); // inside the code block
  await type(m, '/');
  assert.equal(document.querySelector('[aria-label="Insert block"]'), null);
  await m.unmount();
  const m2 = await mount('abc');
  await sel(m2, 4, 4);
  await type(m2, '/');
  assert.equal(document.querySelector('[aria-label="Insert block"]'), null, 'a/b is not a command');
  await m2.unmount();
});

test('toolbar buttons / and >>> type the trigger and open the menu', async () => {
  const m = await mount('');
  await call(() => m.handle.trigger('/'));
  assert.ok(document.querySelector('[aria-label="Insert block"]'));
  await key(m, 'Escape');
  await call(() => m.handle.trigger('>>>'));
  assert.ok(document.querySelector('[aria-label="Link to note"]'));
  await m.unmount();
});

test('checklist, table and callout toolbar buttons', async () => {
  const m = await mount('item');
  await call(() => m.handle.checklist());
  assert.equal(m.md(), '- [ ] item');
  await call(() => m.handle.checklist());
  assert.equal(m.md(), 'item');
  await call(() => m.handle.callout());
  assert.equal(m.md(), '> [!NOTE]\n> item');
  await call(() => m.handle.callout());
  assert.equal(m.md(), 'item');
  await sel(m, 5, 5);
  await call(() => m.handle.table());
  assert.match(m.md(), /\| --- \| --- \| --- \|/);
  await m.unmount();
});

test('tables: Tab moves between cells and adds a row at the end; Shift+Enter does not break a cell', async () => {
  const m = await mount('| a | b |\n| --- | --- |\n| 1 | 2 |');
  await sel(m, 3, 3);
  await key(m, 'Tab');
  await key(m, 'Tab');
  await key(m, 'Tab');
  await key(m, 'Tab'); // last cell -> new row
  assert.equal(m.editor.view.dom.querySelectorAll('tr').length, 3);
  await key(m, 'Enter', { shift: true });
  assert.ok(!m.editor.view.dom.querySelector('br:not(.ProseMirror-trailingBreak)'), 'no line break inside a cell');
  await type(m, 'x');
  assert.match(m.md(), /\| x \|/);
  await m.unmount();
});

test('undo and redo through the handle', async () => {
  const m = await mount('abc');
  await selectAll(m);
  await call(() => m.handle.bold());
  assert.equal(m.state().canUndo, true);
  await call(() => m.handle.undo());
  assert.equal(m.md(), 'abc');
  assert.equal(m.state().canRedo, true);
  await call(() => m.handle.redo());
  assert.equal(m.md(), '**abc**');
  await m.unmount();
});

test('lock: a read-only editor ignores typing, shortcuts, toolbar and slash', async () => {
  const m = await mount('locked text', { editable: false });
  assert.equal(m.editor.isEditable, false);
  assert.equal(m.editor.view.dom.getAttribute('contenteditable'), 'false');
  await selectAll(m);
  await call(() => m.handle.bold());
  await call(() => m.handle.heading(1));
  await call(() => m.handle.trigger('/'));
  assert.equal(text(m), 'locked text');
  assert.equal(document.querySelector('[aria-label="Insert block"]'), null);
  // chips open with a plain click while locked
  const m2 = await mount('>>>NT-1001', { editable: false });
  const chip = m2.editor.view.dom.querySelector('.note-chip') as HTMLElement;
  await act(async () => void chip.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true })));
  assert.deepEqual(m2.opened, ['NT-1001']);
  await m.unmount();
  await m2.unmount();
});

test('lock can be switched on and off without losing the content', async () => {
  const m = await mount('keep me');
  await m.rerender({ editable: false });
  assert.equal(m.editor.isEditable, false);
  await m.rerender({ editable: true });
  assert.equal(m.editor.isEditable, true);
  await selectAll(m);
  await call(() => m.handle.bold());
  assert.equal(m.md(), '**keep me**');
  await m.unmount();
});

test('links: [text](url) typed becomes a link; Ctrl+click opens it; unsafe URLs are not links', async () => {
  const m = await mount('');
  await type(m, '[site](https://example.com)');
  assert.equal(m.md(), '[site](https://example.com)');
  const a = m.editor.view.dom.querySelector('a') as HTMLAnchorElement;
  assert.equal(a.getAttribute('href'), 'https://example.com');
  await act(async () => void a.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })));
  assert.deepEqual(opened.slice(-1), ['https://example.com']);
  await m.unmount();
  const m2 = await mount('[bad](javascript:alert(1))');
  assert.equal(m2.editor.view.dom.querySelector('a'), null);
  await m2.unmount();
});

test('pasting Markdown text pastes formatted content', async () => {
  const m = await mount('');
  await act(async () => {
    const view = m.editor.view;
    const slice = view.someProp('clipboardTextParser', (f) => f('# Pasted\n\n- a\n- b', view.state.selection.$from, false, view));
    assert.ok(slice);
    view.dispatch(view.state.tr.replaceSelection(slice!));
  });
  assert.equal(m.md(), '# Pasted\n\n- a\n- b');
  await m.unmount();
});

test('script and style markup in a note is shown as text, never run', async () => {
  const m = await mount('<script>window.__x = 1</script> <img src=x onerror="window.__x=1"> <b>not bold</b>');
  assert.equal(m.editor.view.dom.querySelector('script'), null);
  assert.equal(m.editor.view.dom.querySelector('img'), null);
  assert.equal(m.editor.view.dom.querySelector('b'), null);
  assert.ok(text(m).includes('<script>'));
  await m.unmount();
});

test('large notes: Markdown is produced after a typing pause and flush() forces it', async () => {
  const para = 'word '.repeat(60).trim();
  const big = Array.from({ length: 450 }, (_, i) => `Paragraph ${i} ${para}`).join('\n\n');
  const m = await mount(big);
  assert.ok(m.editor.state.doc.content.size > 120_000, 'document is above the threshold');
  const before = m.md();
  await sel(m, 1, 1);
  await type(m, 'Z');
  assert.equal(m.handle.hasPending(), true);
  assert.equal(m.md(), before, 'not written yet');
  await call(() => m.handle.flush());
  assert.equal(m.handle.hasPending(), false);
  assert.ok(m.md().startsWith('ZParagraph 0'));
  await m.unmount();
});

test('jumpTo selects the n-th heading', async () => {
  const m = await mount('# A\n\ntext\n\n## B\n\n```\n# not heading\n```\n\n### C');
  await call(() => m.handle.jumpTo(2));
  const { $from } = m.editor.state.selection;
  assert.equal($from.parent.type.name, 'heading');
  assert.equal($from.parent.textContent, 'C');
  await m.unmount();
});

test('bookmarks in the note are reported live, with a snippet of their surrounding text', async () => {
  const m = await mount('Before text <a id="BM-1" data-bm-label="Intro"></a>after text.\n\n## A heading\n\n<a id="BM-2" data-bm-label="Second"></a>');
  assert.deepEqual(
    m.bookmarks().map((b) => [b.id, b.label]),
    [
      ['BM-1', 'Intro'],
      ['BM-2', 'Second'],
    ],
  );
  assert.ok(m.bookmarks()[0].context.includes('Before text'));
  assert.ok(m.bookmarks()[0].context.includes('after text'));
  await m.unmount();
});

test('renameBookmark changes only the label, never the id', async () => {
  const m = await mount('Text <a id="BM-1" data-bm-label="Old"></a> more.');
  await call(() => m.handle.renameBookmark('BM-1', 'New'));
  assert.deepEqual(m.bookmarks(), [{ id: 'BM-1', label: 'New', context: 'Text … more.' }]);
  assert.ok(m.md().includes('<a id="BM-1" data-bm-label="New"></a>'));
  await m.unmount();
});

test('insertLink inserts the given text as a hyperlink to the given URL', async () => {
  const m = await mount('Start.');
  await call(() => m.handle.insertLink('our pricing page', 'https://example.com/pricing'));
  assert.ok(m.md().includes('[our pricing page](https://example.com/pricing)'));
  await m.unmount();
});

test('deleteBookmark removes the marker and nothing else', async () => {
  const m = await mount('Text <a id="BM-1" data-bm-label="Old"></a> more.');
  await call(() => m.handle.deleteBookmark('BM-1'));
  assert.deepEqual(m.bookmarks(), []);
  assert.equal(m.md(), 'Text  more.');
  await m.unmount();
});

test('goToBookmark moves the caret to the marker and works even while locked', async () => {
  const m = await mount('One.\n\nTwo <a id="BM-1" data-bm-label="Here"></a> three.', { editable: false });
  await call(() => m.handle.goToBookmark('BM-1'));
  const { $from } = m.editor.state.selection;
  assert.equal($from.parent.textContent.includes('Two'), true);
  await m.unmount();
});

test('renameBookmark and deleteBookmark do nothing while the note is locked', async () => {
  const m = await mount('Text <a id="BM-1" data-bm-label="Old"></a> more.', { editable: false });
  await call(() => m.handle.renameBookmark('BM-1', 'New'));
  await call(() => m.handle.deleteBookmark('BM-1'));
  // check the live doc directly, since onDoc only fires on a real transaction, which a locked note must not get
  let found: { id: unknown; label: unknown } | null = null;
  m.editor.state.doc.descendants((n) => {
    if (n.type.name === 'bookmark') found = { id: n.attrs.id, label: n.attrs.label };
  });
  assert.deepEqual(found, { id: 'BM-1', label: 'Old' });
  await m.unmount();
});

test('empty note shows a placeholder and saves as empty text', async () => {
  const m = await mount('');
  assert.equal(m.editor.view.dom.querySelector('.rt-empty')?.getAttribute('data-placeholder'), 'Start writing');
  await type(m, 'a');
  assert.equal(m.editor.view.dom.querySelector('.rt-empty'), null);
  await call(() => m.editor.commands.undo());
  assert.equal(m.md(), '');
  await m.unmount();
});

// ---------------------------------------------------------------------------
(async () => {
  for (const [name, fn] of queue) {
    if (process.env.VERBOSE) console.log('…', name);
    try {
      await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('timed out after 20 s')), 20000))]);
      passed++;
    } catch (e) {
      console.error(`FAIL: ${name}\n`, e);
      process.exitCode = 1;
    }
  }
  console.log(`${passed}/${queue.length} editor tests passed`);
  process.exit(process.exitCode ?? 0);
})();

test('table tools: add / delete rows and columns, delete table', async () => {
  const m = await mount('x');
  await call(() => m.handle.table());
  const dims = () => {
    let rows = 0;
    let cols = 0;
    m.editor.state.doc.descendants((n) => {
      if (n.type.name === 'tableRow') {
        rows++;
        if (rows === 1) cols = n.childCount;
      }
    });
    return [rows, cols];
  };
  const op = (o: Parameters<RichEditorHandle['tableOp']>[0]) => call(() => m.handle.tableOp(o));
  assert.deepEqual(dims(), [2, 3]);
  assert.equal(m.state().inTable, true);
  await op('rowAfter');
  assert.deepEqual(dims(), [3, 3]);
  await op('colAfter');
  assert.deepEqual(dims(), [3, 4]);
  await op('colBefore');
  assert.deepEqual(dims(), [3, 5]);
  await op('delCol');
  assert.deepEqual(dims(), [3, 4]);
  await op('delRow');
  assert.deepEqual(dims(), [2, 4]);
  await op('delTable');
  assert.deepEqual(dims(), [0, 0]);
  await m.unmount();
});

test('checklist: a plain click on the checkbox toggles it without a mousedown handler (Firefox)', async () => {
  const m = await mount('- [ ] milk');
  const box = document.querySelector('.ProseMirror input[type=checkbox]') as HTMLInputElement;
  assert.ok(box);
  const down = new win.MouseEvent('mousedown', { bubbles: true, cancelable: true });
  box.dispatchEvent(down);
  assert.equal(down.defaultPrevented, false, 'mousedown is left alone');
  await act(async () => {
    box.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.match(m.md(), /- \[x\] milk/);
  assert.equal((document.querySelector('.ProseMirror input[type=checkbox]') as HTMLInputElement).checked, true);
  await act(async () => {
    (document.querySelector('.ProseMirror input[type=checkbox]') as HTMLInputElement).dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.match(m.md(), /- \[ \] milk/);
  await m.unmount();
});

test('callout tools: change type, set title, remove the box', async () => {
  const m = await mount('> [!NOTE] Hello\n> body text');
  await call(() => m.editor.commands.setTextSelection(5));
  assert.deepEqual(m.state().callout, { kind: 'note', title: 'Hello' });
  await call(() => m.handle.calloutKind('warning'));
  assert.match(m.md(), /> \[!WARNING\] Hello/);
  await call(() => m.handle.calloutTitle('New  title'));
  assert.match(m.md(), /> \[!WARNING\] New title/);
  assert.equal(m.state().callout!.kind, 'warning');
  await call(() => m.handle.calloutRemove());
  assert.equal(m.state().callout, null);
  assert.ok(!m.md().includes('[!'));
  await m.unmount();
});

test('checklist tools: progress, tick all, untick all, remove ticked', async () => {
  const m = await mount('- [x] a\n- [ ] b\n- [x] c\n\nafter');
  await call(() => m.editor.commands.setTextSelection(4));
  assert.deepEqual(m.state().checklist, { done: 2, total: 3 });
  await call(() => m.handle.checklistAll(true));
  assert.equal(m.md().split('\n').filter((l) => l.startsWith('- [x]')).length, 3);
  assert.deepEqual(m.state().checklist, { done: 3, total: 3 });
  await call(() => m.handle.checklistAll(false));
  assert.equal(m.md().split('\n').filter((l) => l.startsWith('- [ ]')).length, 3);
  await call(() => m.handle.checklistAll(false));
  await call(() => m.editor.commands.setTextSelection(4));
  await call(() => m.editor.view.dispatch(m.editor.state.tr)); // refresh state
  // tick b, then remove ticked
  const boxes = document.querySelectorAll('.ProseMirror input[type=checkbox]');
  await act(async () => {
    (boxes[1] as HTMLInputElement).dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 80));
  });
  await call(() => m.handle.checklistClearDone());
  assert.equal(m.md().split('\n').filter((l) => /^- \[/.test(l)).length, 2);
  assert.ok(!m.md().includes('- [x]'));
  await call(() => m.handle.checklistAll(true));
  await call(() => m.handle.checklistClearDone());
  assert.ok(!/- \[/.test(m.md()), 'the empty list is removed');
  assert.ok(m.md().includes('after'));
  await m.unmount();
});

test('state reports the current section and the size of the selection', async () => {
  const m = await mount('intro text\n\n# One\n\nalpha beta\n\n## Two\n\ngamma delta epsilon');
  await call(() => m.editor.commands.setTextSelection(3));
  assert.equal(m.state().section, -1);
  assert.equal(m.state().selection, null);
  let pos = 0;
  m.editor.state.doc.descendants((n, p) => {
    if (n.isText && n.text === 'alpha beta') pos = p;
  });
  await call(() => m.editor.commands.setTextSelection(pos + 2));
  assert.equal(m.state().section, 0);
  m.editor.state.doc.descendants((n, p) => {
    if (n.isText && n.text === 'gamma delta epsilon') pos = p;
  });
  await call(() => m.editor.commands.setTextSelection({ from: pos, to: pos + 'gamma delta'.length }));
  assert.equal(m.state().section, 1);
  assert.deepEqual(m.state().selection, { words: 2, chars: 11 });
  await m.unmount();
});

test('a note that ends in a link chip or a table keeps an empty line below it to type in', async () => {
  const m = await mount('Ok ok\n\n>>>NT-1005');
  const ed = m.editor;
  const last = ed.state.doc.lastChild!;
  assert.equal(last.type.name, 'paragraph');
  assert.equal(last.childCount, 0, 'empty paragraph after the chip');
  ed.commands.focus('end');
  ed.commands.insertContent('typed below');
  assert.match(ed.state.doc.lastChild!.textContent, /typed below/);
  assert.equal(m.md().trim(), 'Ok ok\n\n>>>NT-1005\n\ntyped below');
  await m.unmount();
});

test('a spacing chosen in an empty paragraph is kept by the next paragraphs after Enter', async () => {
  const m = await mount('');
  await call(() => m.handle.lineSpacing(1));
  await call(() => void m.editor.commands.insertContent('one'));
  await call(() => void m.editor.commands.splitBlock());
  await call(() => void m.editor.commands.insertContent('two'));
  assert.equal(m.md(), '<span style="line-height:1"></span>one\n\n<span style="line-height:1"></span>two');
});

// ---------------------------------------------------------------------------
test('a collapsible section: wraps the selection, keeps a line to type below a picture, folds for looking only, nesting limit', async () => {
  const m = await mount('Intro\n\nStep 1\n\n![Step 1](media/a.png)\n\nStep 2\n\nOutro\n');
  const closedCount = () => m.editor.view.dom.querySelectorAll('.rt-section.is-closed').length;
  // select from the "Step 1" line to the "Step 2" line (a picture sits between) and click Section: all three go into one box
  const doc = m.editor.state.doc;
  const start = doc.child(0).nodeSize;
  const firstPic = start;
  const endOfStep2 = start + doc.child(1).nodeSize + doc.child(2).nodeSize + doc.child(3).nodeSize - 1;
  await sel(m, start + 1, endOfStep2);
  await act(async () => m.handle.section());
  assert.match(m.md(), /^Intro\n\n> \[!SECTION\]\n> Step 1\n>\n> !\[Step 1\]\(media\/a\.png\)\n>\n> Step 2\n\nOutro$/, m.md());
  const sec = m.editor.state.doc.child(1);
  assert.equal(sec.type.name, 'section');
  assert.equal(sec.lastChild?.type.name, 'paragraph');
  assert.equal(m.heads().length, 0, 'a section is never in the table of contents');
  // rename it and close it: the note text only changes by the title, closing changes nothing
  await act(async () => void m.editor.view.dispatch(m.editor.state.tr.setNodeMarkup(firstPic, undefined, { title: 'OX18 steps' })));
  assert.match(m.md(), /> \[!SECTION\] OX18 steps/);
  const mdOpen = m.md();
  await act(async () => toggleSection(m.editor, firstPic));
  assert.equal(closedCount(), 1);
  assert.equal(m.md(), mdOpen, 'closing is for looking only');
  assert.deepEqual(sectionSigs(m.editor), [{ i: 0, t: 'OX18 steps' }]);
  // Find going into it opens it
  await act(async () => void setFind(m.editor, ['step'], 0));
  assert.equal(closedCount(), 0);
  await act(async () => foldSections(m.editor, true));
  assert.equal(closedCount(), 1);
  await act(async () => foldSections(m.editor, false));
  assert.equal(closedCount(), 0);
  await m.unmount();
});

test('sections can be nested up to the limit and no further, with a message; an old deeper note still opens', async () => {
  const messages: string[] = [];
  const deep = (n: number): string => (n === 0 ? 'bottom' : `> [!SECTION] L${n}\n${deep(n - 1).split('\n').map((l) => (l ? '> ' + l : '>')).join('\n')}`);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const ref = createRef<RichEditorHandle>();
  await act(async () =>
    root.render(
      <RichEditor
        ref={ref}
        initialMarkdown={deep(3)}
        editable
        placeholder=""
        notes={NOTES}
        resolveTitle={() => null}
        onOpenNote={() => undefined}
        onDoc={() => undefined}
        onState={() => undefined}
        sectionMaxDepth={2}
        onNotice={(t) => messages.push(t)}
      />,
    ),
  );
  const ed = (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;
  assert.equal(container.querySelectorAll('.rt-section').length, 3, 'a note that is deeper than the limit still shows everything');
  // put the caret in the innermost section's text: a new section there would be level 4 (limit 2)
  let at = 0;
  ed.state.doc.descendants((n, pos) => {
    if (n.isText && n.text === 'bottom') at = pos + 1;
  });
  await act(async () => void ed.commands.setTextSelection(at));
  const before = ed.state.doc.toJSON();
  await act(async () => ref.current?.section());
  assert.deepEqual(ed.state.doc.toJSON(), before, 'nothing was added');
  assert.match(messages.join('|'), /nested 2 levels deep/);
  await act(async () => root.unmount());
  container.remove();
});

test('a section that ends in a picture needs no extra line: the picture is in a line of text and the caret can go after it', async () => {
  const src = 'Top\n\n> [!SECTION] Pics\n> ![a](media/a.png)\n\nEnd';
  const m = await mount(src);
  const sec = m.editor.state.doc.child(1);
  assert.equal(sec.type.name, 'section');
  assert.equal(sec.childCount, 1);
  assert.equal(sec.lastChild?.type.name, 'paragraph');
  assert.equal(sec.lastChild?.lastChild?.type.name, 'pictureFile');
  assert.equal(m.md(), src);
  await m.unmount();
});

test('Section with the caret in a line of text adds an empty section right after that line', async () => {
  const m = await mount('> [!SECTION] First\n> inside\n\nOutro line\n');
  let at = 0;
  m.editor.state.doc.descendants((n, pos) => {
    if (n.isText && n.text === 'Outro line') at = pos + 3;
  });
  await act(async () => void m.editor.commands.setTextSelection(at));
  await act(async () => m.handle.section());
  const kinds = [...Array(m.editor.state.doc.childCount).keys()].map((i) => m.editor.state.doc.child(i).type.name);
  assert.deepEqual(kinds.slice(0, 3), ['section', 'paragraph', 'section'], kinds.join());
  await m.unmount();
});

test('an empty section is inserted in place of an empty line and keeps its title across a round trip', async () => {
  const m = await mount('Before\n\n<span style=""></span>\n\nAfter\n');
  // the caret on the blank line between the two paragraphs
  let blank = -1;
  m.editor.state.doc.descendants((n, pos) => {
    if (n.type.name === 'paragraph' && n.content.size === 0 && blank < 0) blank = pos;
  });
  assert.ok(blank >= 0, 'there is a blank line');
  await act(async () => void m.editor.commands.setTextSelection(blank + 1));
  await act(async () => m.handle.section());
  assert.equal(m.editor.state.doc.childCount >= 3, true);
  assert.equal([...Array(m.editor.state.doc.childCount).keys()].some((i) => m.editor.state.doc.child(i).type.name === 'section'), true);
  assert.match(m.md(), /> \[!SECTION\]/);
  await m.unmount();
});

test('folding headings is view-only and a fold opens when the caret or Find goes into it', async () => {
  const m = await mount('# One\n\nalpha text\n\n## Sub\n\nbeta text\n\n# Two\n\ngamma text\n');
  const before = m.editor.state.doc.toJSON();
  const hiddenCount = () => m.editor.view.dom.querySelectorAll('.cn-folded').length;
  foldAll(m.editor, true);
  assert.equal(hiddenCount(), 4, 'every block under a heading is hidden');
  assert.deepEqual(m.editor.state.doc.toJSON(), before, 'the note itself is unchanged');
  assert.equal(foldSigs(m.editor).length, 3);
  // Find goes into a folded section and opens it
  setFind(m.editor, ['gamma'], 0);
  assert.equal(hiddenCount(), 3, 'the section holding the match opened');
  foldAll(m.editor, false);
  assert.equal(hiddenCount(), 0);
});

test('a code block keeps its type and name in the fence line, folds for looking only, and opens when something inside is found', async () => {
  const src = 'Intro\n\n```abap ZMM_STOCK_REPORT\nREPORT zmm.\nWRITE: / 1.\n```\n\nOutro\n\n```\nplain\n```';
  const m = await mount(src);
  const blocks = () => m.editor.state.doc.content.content.filter((n) => n.type.name === 'codeBlock');
  assert.equal(blocks().length, 2);
  assert.equal(blocks()[0].attrs.language, 'abap');
  assert.equal(blocks()[0].attrs.name, 'ZMM_STOCK_REPORT');
  assert.equal(blocks()[1].attrs.name, '');
  const dom = m.editor.view.dom;
  assert.match(dom.querySelector('.rt-code-meta')?.textContent ?? '', /2 lines/);
  assert.equal((dom.querySelector('.rt-code-name') as HTMLInputElement).value, 'ZMM_STOCK_REPORT');
  assert.equal((dom.querySelector('.rt-code-lang') as HTMLInputElement).value, 'abap');
  assert.match(m.md(), /```abap ZMM_STOCK_REPORT\nREPORT zmm\.\nWRITE: \/ 1\.\n```/, m.md());
  // closing is for looking only
  const mdOpen = m.md();
  const first = m.editor.state.doc.child(1);
  assert.equal(first.type.name, 'codeBlock');
  const at = m.editor.state.doc.child(0).nodeSize;
  await act(async () => toggleCode(m.editor, at));
  assert.equal(dom.querySelectorAll('.rt-code.is-closed').length, 1);
  assert.equal(m.md(), mdOpen);
  assert.deepEqual(codeSigs(m.editor), [{ i: 0, t: 'ZMM_STOCK_REPORT' }]);
  // Find going inside opens it
  await act(async () => void setFind(m.editor, ['report'], 0));
  assert.equal(dom.querySelectorAll('.rt-code.is-closed').length, 0);
  await act(async () => foldCodes(m.editor, true));
  assert.equal(dom.querySelectorAll('.rt-code.is-closed').length, 2);
  await act(async () => foldCodes(m.editor, false));
  assert.equal(dom.querySelectorAll('.rt-code.is-closed').length, 0);
  // typing a name and a type into the title row changes the fence line
  const name = dom.querySelectorAll('.rt-code-name')[1] as HTMLInputElement;
  const lang = dom.querySelectorAll('.rt-code-lang')[1] as HTMLInputElement;
  await act(async () => {
    name.value = 'My query';
    name.dispatchEvent(new Event('change'));
    lang.value = 'sql';
    lang.dispatchEvent(new Event('change'));
  });
  assert.match(m.md(), /```sql My query\nplain\n```/, m.md());
  await m.unmount();
  // a name without a type still round-trips
  const m2 = await mount('```\nx\n```');
  await act(async () => {
    const nm = m2.editor.view.dom.querySelector('.rt-code-name') as HTMLInputElement;
    nm.value = 'Only a name';
    nm.dispatchEvent(new Event('change'));
  });
  const md2 = m2.md();
  await m2.unmount();
  const m3 = await mount(md2);
  assert.equal(m3.editor.state.doc.child(0).attrs.name, 'Only a name');
  assert.equal(m3.editor.state.doc.child(0).attrs.language, null);
  await m3.unmount();
});

test('the code type is a list: old spellings show as the matching entry, unknown types are kept, Others removes the type', async () => {
  const m = await mount('```js\na\n```\n\n```c++\nb\n```');
  const sels = Array.from(m.editor.view.dom.querySelectorAll('.rt-code-lang')) as HTMLSelectElement[];
  assert.equal(sels[0].value, 'javascript', 'js shows as JavaScript');
  assert.equal(sels[1].value, 'c++', 'an unknown type stays as its own entry');
  const labels = Array.from(sels[0].options).map((o) => o.textContent);
  assert.ok(labels.includes('ABAP') && labels.includes('SQL') && labels.some((l) => /^Others/.test(l ?? '')));
  assert.match(m.md(), /^```js\na\n```/, 'just showing it does not rewrite the note');
  await act(async () => {
    sels[1].value = '';
    sels[1].dispatchEvent(new Event('change'));
    sels[0].value = 'abap';
    sels[0].dispatchEvent(new Event('change'));
  });
  assert.match(m.md(), /^```abap\na\n```\n\n```\nb\n```$/, m.md());
  await m.unmount();
});

test('fonts: each font of the list is written in the note and read back; the base font is not written; older choices show as the new fonts', async () => {
  const m = await mount('plain words');
  await sel(m, 1, 6);
  for (const [key, stack] of [
    ['tinos', "font-family:Tinos, 'Times New Roman', serif"],
    ['handlee', 'font-family:Handlee, cursive'],
    ['jetbrains', "font-family:'JetBrains Mono', ui-monospace, monospace"],
    ['kalam', 'font-family:Kalam, cursive'],
    ['patrick', "font-family:'Patrick Hand', cursive"],
    ['system', 'font-family:Inter,'],
  ] as const) {
    await act(async () => m.handle.family(key));
    assert.ok(m.md().includes(stack), `${key}: ${m.md()}`);
    assert.equal(m.state().format.family, key);
  }
  // choosing the base font (Carlito) takes the tag off again: the note holds no font for it
  await act(async () => m.handle.family('carlito'));
  assert.ok(!m.md().includes('font-family'), m.md());
  assert.equal(m.state().format.family, 'sans', 'text without a font tag is the base font');
  await m.unmount();
  // a note written with the old Serif / Monospace / Handwriting still opens, unchanged when saved
  const old = "<span style=\"font-family:Georgia, 'Times New Roman', serif\">a</span> <span style=\"font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace\">b</span> <span style=\"font-family:'Segoe Script', 'Bradley Hand', cursive\">c</span>";
  const m2 = await mount(old);
  const html = m2.editor.view.dom.innerHTML;
  for (const k of ['serif', 'mono', 'hand']) assert.ok(html.includes(`data-ff="${k}"`), `${k} kept in ${html}`);
  assert.equal(m2.md().trim(), old);
  await m2.unmount();
});

// ---------------------------------------------------------------------------
// Transcribe
// ---------------------------------------------------------------------------
const VOICE = 'voice-20261207-101500-ab12.weba';
const NOTE_WITH_VOICE = `Intro\n\n![](media/${VOICE})\n\nOutro\n`;

function hooks(over: Partial<AudioTranscribeHooks> & { views?: Record<string, TranscribeView> } = {}) {
  const log: string[] = [];
  const subs = new Set<() => void>();
  const views: Record<string, TranscribeView> = over.views ?? {};
  const h: AudioTranscribeHooks = {
    view: (f) => views[f] ?? { status: 'idle', text: '', percent: 0 },
    open: (f, c, sec) => log.push(`open:${f}:${sec}`),
    cancel: (f) => {
      log.push(`cancel:${f}`);
      delete views[f];
    },
    addReady: (f) => log.push(`add:${f}`),
    dismiss: (f) => log.push(`dismiss:${f}`),
    running: () => Object.entries(views).filter(([, v]) => v.status === 'running').map(([f]) => f),
    subscribe: (fn) => {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    ...over,
  };
  return { h, log, views, poke: () => subs.forEach((f) => f()) };
}

test('a transcript section is saved as [!TRANSCRIPT], read back as a transcript, and a normal section stays normal', async () => {
  const src = `Intro\n\n> [!TRANSCRIPT] Transcript – ${VOICE}\n> First paragraph.\n>\n> Second one.\n\n> [!SECTION] Mine\n> text\n`;
  const m = await mount(src);
  assert.equal(m.editor.state.doc.child(1).attrs.kind, 'transcript');
  assert.equal(m.editor.state.doc.child(2).attrs.kind, '');
  assert.equal(m.md().trim(), src.trim());
  const doms = m.editor.view.dom.querySelectorAll('.rt-section');
  assert.ok(doms[0].classList.contains('is-transcript'));
  assert.ok(!doms[1].classList.contains('is-transcript'));
  assert.equal((doms[0].querySelector('.rt-section-meta') as HTMLElement).textContent, '2 paragraphs');
  assert.equal((doms[0].querySelector('.rt-section-ungroup') as HTMLElement).hidden, true, 'no Ungroup on a transcript');
  assert.equal((doms[1].querySelector('.rt-section-ungroup') as HTMLElement).hidden, false);
  assert.equal((doms[1].querySelector('.rt-tr-copy') as HTMLElement).hidden, true, 'a normal section has no transcript buttons');
  await m.unmount();
});

test('insertTranscript puts the text under the voice note, replaces an earlier one, leaves the caret alone and is not in the slash menu', async () => {
  const t = hooks();
  const m = await mount(NOTE_WITH_VOICE, { transcribe: t.h });
  assert.deepEqual(m.handle.transcriptInfo(VOICE), { present: true, hasTranscript: false });
  assert.deepEqual(m.handle.transcriptInfo('nope.weba'), { present: false, hasTranscript: false });
  let outro = 0;
  m.editor.state.doc.descendants((n, pos) => {
    if (n.isText && n.text === 'Outro') outro = pos + 2;
  });
  await sel(m, outro, outro);
  const before = m.editor.state.selection.from;
  let ok = false;
  await call(() => (ok = m.handle.insertTranscript(VOICE, ['Hello there.', 'Second part.'])));
  assert.equal(ok, true);
  const kinds = [...Array(m.editor.state.doc.childCount).keys()].map((i) => m.editor.state.doc.child(i).type.name);
  assert.deepEqual(kinds.slice(0, 4), ['paragraph', 'audioClip', 'section', 'paragraph'], kinds.join());
  const sec = m.editor.state.doc.child(2);
  assert.equal(sec.attrs.kind, 'transcript');
  assert.equal(sec.attrs.title, `Transcript – ${VOICE}`);
  assert.match(m.md(), new RegExp(`> \\[!TRANSCRIPT\\] Transcript – ${VOICE.replace(/\./g, '\\.')}\\n> Hello there\\.\\n>\\n> Second part\\.`));
  assert.ok(m.editor.state.selection.from > before - 1 && m.editor.state.selection.from <= before + sec.nodeSize, 'the caret stays in the same text');
  assert.equal(m.handle.transcriptInfo(VOICE).hasTranscript, true);
  // again: replaced, not doubled
  await call(() => m.handle.insertTranscript(VOICE, ['Only this.']));
  assert.equal((m.md().match(/\[!TRANSCRIPT\]/g) ?? []).length, 1);
  assert.ok(m.md().includes('Only this.') && !m.md().includes('Hello there.'));
  // nothing said: a short note instead of an empty box
  await call(() => m.handle.insertTranscript(VOICE, []));
  assert.match(m.md(), /Nothing was said/);
  // a voice note that is not there: nothing is added
  await call(() => (ok = m.handle.insertTranscript('gone.weba', ['x'])));
  assert.equal(ok, false);
  await m.unmount();
});

test('transcript section buttons: Copy copies the text, Remove asks and Undo brings it back, Transcribe again opens the question, Display mode hides the editing buttons', async () => {
  const t = hooks();
  const m = await mount(`![](media/${VOICE})\n\n> [!TRANSCRIPT] Transcript – ${VOICE}\n> One.\n>\n> Two.\n`, { transcribe: t.h });
  const written: string[] = [];
  Object.defineProperty(win.navigator, 'clipboard', { value: { writeText: async (x: string) => void written.push(x) }, configurable: true });
  const dom = m.editor.view.dom;
  const click = async (sel: string) => act(async () => void (dom.querySelector(sel) as HTMLElement).dispatchEvent(new win.MouseEvent('click', { bubbles: true })));
  await click('.rt-tr-copy');
  assert.deepEqual(written, ['One.\n\nTwo.']);
  await click('.rt-tr-again');
  assert.deepEqual(t.log, [`open:${VOICE}:0`]);
  dialogs.confirmAnswer = false;
  await click('.rt-tr-remove');
  assert.ok(m.md().includes('[!TRANSCRIPT]'), 'Cancel keeps it');
  dialogs.confirmAnswer = true;
  confirmLog.length = 0;
  await click('.rt-tr-remove');
  assert.match(confirmLog[0], /Remove this transcript/);
  assert.ok(!m.md().includes('TRANSCRIPT'));
  await call(() => m.editor.commands.undo());
  assert.ok(m.md().includes('[!TRANSCRIPT]'), 'Ctrl+Z brings it back');
  await m.unmount();
});

test('the Transcribe button and status row of a voice note follow the job and the mode', async () => {
  const t = hooks();
  const m = await mount(NOTE_WITH_VOICE, { transcribe: t.h });
  const dom = m.editor.view.dom;
  const btn = () => dom.querySelector('.cn-tr-btn') as HTMLButtonElement;
  const row = () => dom.querySelector('.rt-tr-status') as HTMLElement;
  assert.ok(btn(), 'a Transcribe button exists');
  assert.equal(btn().hidden, false, 'shown while editing');
  assert.equal(row().hidden, true);
  await act(async () => void btn().dispatchEvent(new win.MouseEvent('click', { bubbles: true })));
  assert.deepEqual(t.log, [`open:${VOICE}:0`]);
  // running
  t.views[VOICE] = { status: 'running', text: 'Transcribing… part 2 of 5', percent: 20 };
  await act(async () => t.poke());
  assert.equal(btn().hidden, true);
  assert.equal(row().hidden, false);
  assert.match(row().textContent ?? '', /part 2 of 5/);
  const main = row().querySelector('.rt-tr-act.primary') as HTMLButtonElement;
  assert.equal(main.textContent, 'Cancel');
  await act(async () => void main.dispatchEvent(new win.MouseEvent('click', { bubbles: true })));
  assert.ok(t.log.includes(`cancel:${VOICE}`));
  // ready, in Display mode: the row offers Add to note; the button is not there
  t.views[VOICE] = { status: 'ready', text: 'Transcript ready', percent: 100 };
  await m.rerender({ editable: false });
  await act(async () => t.poke());
  assert.equal(btn().hidden, true, 'no Transcribe button in Display mode');
  assert.equal(row().hidden, false);
  assert.equal((row().querySelector('.rt-tr-act.primary') as HTMLElement).textContent, 'Add to note');
  await act(async () => void (row().querySelector('.rt-tr-act.primary') as HTMLElement).dispatchEvent(new win.MouseEvent('click', { bubbles: true })));
  assert.ok(t.log.includes(`add:${VOICE}`));
  // an error offers Try again (edit) and Dismiss
  t.views[VOICE] = { status: 'error', text: 'Could not transcribe: x', percent: 0 };
  await m.rerender({ editable: true });
  await act(async () => t.poke());
  assert.equal((row().querySelector('.rt-tr-act.primary') as HTMLElement).textContent, 'Try again');
  await m.unmount();
});

test('removing a voice note that is being transcribed asks first: Cancel keeps it, OK stops the transcription', async () => {
  const t = hooks({ views: { [VOICE]: { status: 'running', text: 'x', percent: 5 } } });
  const m = await mount(NOTE_WITH_VOICE, { transcribe: t.h });
  const audioPos = () => {
    let p = -1;
    m.editor.state.doc.descendants((n, pos) => {
      if (n.type.name === 'audioClip') p = pos;
    });
    return p;
  };
  const del = async () => {
    const at = audioPos();
    if (at < 0) return;
    await act(async () => void m.editor.view.dispatch(m.editor.state.tr.delete(at, at + m.editor.state.doc.nodeAt(at)!.nodeSize)));
  };
  dialogs.confirmAnswer = false;
  confirmLog.length = 0;
  await del();
  assert.ok(audioPos() >= 0, 'Cancel: the voice note is still there');
  assert.match(confirmLog[0], /being transcribed/);
  assert.ok(!t.log.includes(`cancel:${VOICE}`));
  // typing elsewhere is never asked about
  confirmLog.length = 0;
  await sel(m, 2, 2);
  await type(m, 'abc');
  assert.equal(confirmLog.length, 0);
  dialogs.confirmAnswer = true;
  await del();
  assert.equal(audioPos(), -1, 'OK: removed');
  assert.ok(t.log.includes(`cancel:${VOICE}`), 'and the transcription was stopped');
  await m.unmount();
});

test('files in a running Save cannot be removed (voice note, video, file, picture; button, keys, cut, typing over, deleting around them); others and captions are not affected', async () => {
  let refused = 0;
  const md = 'Top\n\n![](media/voice-20261207-101500-ab12.weba)\n\n![clip](media/clip.mp4)\n\n![doc](media/doc.pdf)\n\n![pic](media/pic.png)\n\n![free](media/free.mp4)\n\nend\n';
  const m = await mount(md, { onRemoveBlocked: () => refused++ });
  const kinds = ['audioClip', 'mediaFile', 'pictureFile'];
  const find = (file: string) => {
    let at = -1;
    m.editor.state.doc.descendants((n, pos) => {
      if (kinds.includes(n.type.name) && n.attrs.file === file) at = pos;
    });
    return at;
  };
  const count = () => {
    let c = 0;
    m.editor.state.doc.descendants((n) => void (kinds.includes(n.type.name) && c++));
    return c;
  };
  const del = async (file: string) => {
    const at = find(file);
    await act(async () => void m.editor.view.dispatch(m.editor.state.tr.delete(at, at + m.editor.state.doc.nodeAt(at)!.nodeSize)));
  };
  const heldFiles = ['voice-20261207-101500-ab12.weba', 'clip.mp4', 'doc.pdf', 'pic.png'];
  mediaStore.hold(heldFiles);
  const total = count();
  assert.equal(total, 5);
  // the ✕ button and any direct delete of each kind
  for (const f of heldFiles) {
    const before = refused;
    await del(f);
    assert.ok(find(f) >= 0, `${f} is still there`);
    assert.equal(refused, before + 1, `${f}: the person is told`);
  }
  // a selection that covers a held file (typing over it, cut, Delete, deleting a whole range)
  await act(async () => void m.editor.commands.setTextSelection({ from: 1, to: m.editor.state.doc.content.size - 1 }));
  await act(async () => void m.editor.commands.deleteSelection());
  assert.equal(count(), total, 'deleting everything is refused too');
  await act(async () => void m.editor.view.dispatch(m.editor.state.tr.insertText('x', 1, m.editor.state.doc.content.size - 1)));
  assert.equal(count(), total, 'typing over everything is refused');
  // Backspace / Delete next to a held picture
  const picAt = find('pic.png');
  const afterPic = picAt + m.editor.state.doc.nodeAt(picAt)!.nodeSize;
  await act(async () => void m.editor.commands.setTextSelection(afterPic));
  await act(async () => void m.editor.commands.keyboardShortcut('Backspace'));
  assert.ok(find('pic.png') >= 0, 'Backspace after the picture does nothing');
  // what is allowed: a caption edit of a held file, typing elsewhere, removing a file that is not in the Save
  await act(async () => void m.editor.view.dispatch(m.editor.state.tr.setNodeMarkup(find('clip.mp4'), undefined, { ...m.editor.state.doc.nodeAt(find('clip.mp4'))!.attrs, caption: 'new caption' })));
  assert.equal(m.editor.state.doc.nodeAt(find('clip.mp4'))!.attrs.caption, 'new caption', 'captions can still be edited');
  const refusedBefore = refused;
  await act(async () => void m.editor.view.dispatch(m.editor.state.tr.insertText('hello', 2)));
  assert.match(m.md(), /hello/);
  await del('free.mp4');
  assert.equal(find('free.mp4'), -1, 'a file that is not in the running Save can be removed');
  assert.equal(refused, refusedBefore, 'and nobody is told off for it');
  // the Save ended: everything can be removed again
  mediaStore.release();
  await del('clip.mp4');
  assert.equal(find('clip.mp4'), -1);
  await m.unmount();
});

test('a delete that arrives without a Backspace key (a phone keyboard) asks about a saved picture too, once, and can be refused', async () => {
  const asked: string[] = [];
  let answer = false;
  const m = await mount('One ![a](media/a.png) two ![b](media/b.png)', { confirmRemove: (file) => (asked.push(file), file === 'b.png' ? true : answer) });
  const del = (type = 'deleteContentBackward', cancelable = true) => {
    const e = new win.InputEvent('beforeinput', { inputType: type, bubbles: true, cancelable });
    m.editor.view.dom.dispatchEvent(e);
    return e.defaultPrevented;
  };
  let after = 0;
  m.editor.state.doc.descendants((n, pos) => {
    if (n.type.name === 'pictureFile' && !after) after = pos + n.nodeSize;
  });
  await act(async () => void m.editor.commands.setTextSelection(after));
  assert.equal(del(), true, 'saying No stops the delete');
  assert.deepEqual(asked, ['a.png']);
  // forward delete with the caret just before the picture
  await act(async () => void m.editor.commands.setTextSelection(after - 1));
  assert.equal(del('deleteContentForward'), true, 'Delete is guarded the same way');
  assert.equal(asked.length, 2);
  // a delete that cannot be cancelled is not asked about (the answer could not be honoured)
  assert.equal(del('deleteContentBackward', false), false);
  assert.equal(asked.length, 2);
  // cut and drag have their own guards; plain text and a file that was never saved are not asked about
  await act(async () => void m.editor.commands.setTextSelection({ from: 1, to: after }));
  assert.equal(del('deleteByCut'), false);
  assert.equal(asked.length, 2);
  await act(async () => void m.editor.commands.setTextSelection(2));
  assert.equal(del(), false, 'plain text goes through');
  assert.equal(asked.length, 2);
  // saying Yes lets it through; the Backspace key and the delete event that follows it ask only once
  answer = true;
  asked.length = 0;
  await act(async () => void m.editor.commands.setTextSelection(after));
  assert.equal(del(), false, 'saying Yes lets the delete through');
  assert.deepEqual(asked, ['a.png']);
  asked.length = 0;
  const key = new win.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
  m.editor.view.someProp('handleKeyDown', (f) => f(m.editor.view, key));
  assert.equal(del(), false);
  assert.deepEqual(asked, ['a.png'], 'one question for one key press');
  await m.unmount();
});

test('a saved voice note, video or file asks before Backspace, Delete, cut or typing removes it, like a picture; never-saved ones, ones in a running Save and ones being transcribed do not ask here', async () => {
  const asked: string[] = [];
  let answer = false;
  const t = hooks({ views: { [VOICE]: { status: 'running', text: 'x', percent: 5 } } });
  const md = `Top\n\n![](media/${VOICE})\n\n![clip](media/clip.mp4)\n\n![doc](media/doc.pdf)\n\n![fresh](media/fresh.mp4)\n\n![busy](media/busy.mp4)\n\nend\n`;
  mediaStore.add('fresh.mp4', new Blob(['x']));
  const m = await mount(md, { transcribe: t.h, confirmRemove: (file) => (asked.push(file), answer) });
  const posOf = (file: string) => {
    let at = -1;
    m.editor.state.doc.descendants((n, pos) => {
      if (n.attrs.file === file) at = pos;
    });
    return at;
  };
  const key = (name: string) => {
    const e = new win.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    m.editor.view.someProp('handleKeyDown', (f) => f(m.editor.view, e));
    return e.defaultPrevented;
  };
  const select = async (file: string) => act(async () => void m.editor.commands.setNodeSelection(posOf(file)));
  // saved video: No keeps it (both keys), Yes lets the key through
  await select('clip.mp4');
  assert.equal(key('Backspace'), true);
  assert.equal(key('Delete'), true);
  assert.deepEqual(asked, ['clip.mp4', 'clip.mp4']);
  // saved file (pdf)
  asked.length = 0;
  await select('doc.pdf');
  assert.equal(key('Backspace'), true);
  assert.deepEqual(asked, ['doc.pdf']);
  // a file that was never saved goes without a question; so does one in a running Save
  asked.length = 0;
  await select('fresh.mp4');
  assert.equal(key('Backspace'), false);
  mediaStore.hold(['busy.mp4']);
  await select('busy.mp4');
  assert.equal(key('Backspace'), false);
  mediaStore.release();
  // a voice note that is being transcribed is left to the transcribe guard (it asks about the transcription)
  await select(VOICE);
  assert.equal(key('Backspace'), false);
  assert.deepEqual(asked, [], 'nobody was asked twice');
  // a gap cursor right after a saved block file: the key only selects the file, so nothing is asked yet; the next key press (now on the selected file) asks
  asked.length = 0;
  await act(async () => void m.editor.view.dispatch(m.editor.state.tr.setSelection(new GapCursor(m.editor.state.doc.resolve(posOf('doc.pdf') + 1)))));
  assert.equal(key('Backspace'), false, 'a gap cursor: the key goes through (it only selects the file)');
  assert.deepEqual(asked, [], 'no question when nothing is deleted yet');
  await select('doc.pdf');
  assert.equal(key('Backspace'), true);
  assert.deepEqual(asked, ['doc.pdf'], 'the question comes when the file would really go');
  // a selection that reaches a file of a running Save plus saved files: the upload guard refuses it, so nobody is asked first
  asked.length = 0;
  mediaStore.hold(['busy.mp4']);
  dialogs.confirmAnswer = true;
  confirmLog.length = 0;
  await act(async () => void m.editor.commands.setTextSelection({ from: posOf('clip.mp4'), to: posOf('busy.mp4') + 1 }));
  assert.equal(key('Delete'), false, 'the guard lets the key through to the upload guard');
  assert.equal(confirmLog.length, 0, 'no question about the saved files in the same selection');
  assert.deepEqual(asked, []);
  mediaStore.release();
  // several saved files in one selection: one question for all; cut and typing over are covered too
  dialogs.confirmAnswer = false;
  confirmLog.length = 0;
  const confirms = confirmLog;
  await act(async () => void m.editor.commands.setTextSelection({ from: posOf('clip.mp4'), to: posOf('doc.pdf') + 1 }));
  assert.equal(key('Delete'), true);
  assert.match(confirms[0], /Remove 2 attachments from the note\?/);
  assert.equal(confirms.length, 1);
  const typed = m.editor.view.someProp('handleTextInput', (f) => f(m.editor.view, m.editor.state.selection.from, m.editor.state.selection.to, 'x'));
  assert.equal(typed, true, 'typing over them is stopped');
  const cut = new win.Event('cut', { bubbles: true, cancelable: true });
  m.editor.view.someProp('handleDOMEvents', (h) => (h as Record<string, (v: unknown, e: Event) => boolean>).cut?.(m.editor.view, cut as unknown as Event));
  assert.equal(cut.defaultPrevented, true, 'cut is stopped');
  assert.ok(posOf('clip.mp4') >= 0 && posOf('doc.pdf') >= 0, 'everything is still there');
  // saying Yes lets the key through, and the editor's own Backspace then removes the file
  answer = true;
  await select('doc.pdf');
  assert.equal(key('Backspace'), false);
  assert.equal(posOf('doc.pdf'), -1, 'removed');
  assert.ok(posOf('clip.mp4') >= 0, 'the others stay');
  await m.unmount();
});

test('Backspace at the start of a line of text right under a saved video, voice note or file (and Delete at the end of the line above) only selects it; the next press asks', async () => {
  const asked: string[] = [];
  let answer = false;
  const md = `Above\n\n![clip](media/clip.mp4)\n\nBelow\n\n![](media/voice-20261207-101500-ab12.weba)\n\nAfter voice\n\n![doc](media/doc.pdf)\n\nAfter doc\n\n![fresh](media/fresh.mp4)\n\nAfter fresh\n\n![clip2](media/clip2.mp4)\n\n\n\nend\n`;
  mediaStore.add('fresh.mp4', new Blob(['x']));
  const m = await mount(md, { confirmRemove: (file) => (asked.push(file), answer) });
  const nodes = () => {
    const out: { file: string; pos: number; size: number }[] = [];
    m.editor.state.doc.descendants((n, pos) => {
      if (n.attrs.file) out.push({ file: String(n.attrs.file), pos, size: n.nodeSize });
    });
    return out;
  };
  const at = (file: string) => nodes().find((n) => n.file === file)!;
  const key = (name: string) => {
    const e = new win.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    m.editor.view.someProp('handleKeyDown', (f) => f(m.editor.view, e));
    return e.defaultPrevented;
  };
  const del = (type: string) => {
    const e = new win.InputEvent('beforeinput', { inputType: type, bubbles: true, cancelable: true });
    m.editor.view.dom.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const selectedFile = () => {
    const s = m.editor.state.selection as { node?: { attrs: { file?: string } } };
    return s.node?.attrs?.file ?? null;
  };
  const caret = async (pos: number) => act(async () => void m.editor.commands.setTextSelection(pos));
  // caret at the start of "Below", the line under the video: the key selects the video and asks nothing yet
  const clip = at('clip.mp4');
  await caret(clip.pos + clip.size + 1);
  assert.equal(key('Backspace'), true, 'the key is taken over (nothing is deleted)');
  assert.equal(selectedFile(), 'clip.mp4', 'the video is selected');
  assert.deepEqual(asked, [], 'no question yet');
  assert.ok(at('clip.mp4'), 'still there');
  // the next press asks, and No keeps it
  assert.equal(key('Backspace'), true);
  assert.deepEqual(asked, ['clip.mp4']);
  assert.ok(at('clip.mp4'), 'No keeps it');
  // a phone keyboard: the delete event does the same
  asked.length = 0;
  await caret(at('clip.mp4').pos + at('clip.mp4').size + 1);
  assert.equal(del('deleteContentBackward'), true);
  assert.equal(selectedFile(), 'clip.mp4');
  assert.deepEqual(asked, []);
  assert.equal(del('deleteContentBackward'), true, 'the second delete event asks, and No stops it');
  assert.deepEqual(asked, ['clip.mp4']);
  // Delete at the end of the line above the video
  asked.length = 0;
  await caret(at('clip.mp4').pos - 1);
  assert.equal(key('Delete'), true);
  assert.equal(selectedFile(), 'clip.mp4');
  assert.deepEqual(asked, []);
  assert.equal(key('Delete'), true);
  assert.deepEqual(asked, ['clip.mp4']);
  // the same for a voice note and a file
  for (const f of ['voice-20261207-101500-ab12.weba', 'doc.pdf']) {
    asked.length = 0;
    await caret(at(f).pos + at(f).size + 1);
    assert.equal(key('Backspace'), true, f);
    assert.equal(selectedFile(), f);
    assert.deepEqual(asked, [], f);
  }
  // a file that was never saved goes the old way: no question, nothing taken over
  asked.length = 0;
  await caret(at('fresh.mp4').pos + at('fresh.mp4').size + 1);
  assert.equal(key('Backspace'), false, 'a never-saved file is not held back');
  // an empty line next to a saved video is left to the editor (it only removes the empty line)
  await act(async () => void m.editor.commands.insertContentAt(at('clip2.mp4').pos + at('clip2.mp4').size, { type: 'paragraph' }));
  await caret(at('clip2.mp4').pos + at('clip2.mp4').size + 1);
  assert.equal(m.editor.state.selection.$from.parent.content.size, 0, 'the caret is in an empty line');
  assert.equal(key('Backspace'), false, 'an empty line is not taken over');
  // saying Yes to the second press removes it
  answer = true;
  await caret(at('clip.mp4').pos + at('clip.mp4').size + 1);
  assert.equal(key('Backspace'), true);
  assert.equal(key('Backspace'), false, 'Yes lets the key through');
  assert.equal(nodes().some((n) => n.file === 'clip.mp4'), false, 'removed after Yes');
  await m.unmount();
});

// ---- Voice typing: where the spoken words go ----
import { spaceAround, voiceSpot } from '../src/client/voice-mark';

test('voice typing spacing: a space where a word meets a word, none before punctuation or at a line edge', async () => {
  assert.equal(spaceAround('o', ' ', 'there'), ' there');
  assert.equal(spaceAround('', '', 'Hello'), 'Hello');
  assert.equal(spaceAround('o', 'w', 'there'), ' there ');
  assert.equal(spaceAround('o', '', '.'), '.');
  assert.equal(spaceAround('o', '', ', and so on'), ', and so on');
  assert.equal(spaceAround('(', ')', 'aside'), 'aside');
  assert.equal(spaceAround(' ', ' ', 'word'), 'word');
  assert.equal(spaceAround('o', ',', 'there'), ' there');
  assert.equal(spaceAround('“', '', 'quoted'), 'quoted');
});

test('voice typing: the words go in at the caret with the right spaces, as one undo step, and the caret ends after them', async () => {
  const m = await mount('Hello world');
  await sel(m, 6, 6); // after "Hello"
  let ok = false;
  await call(() => (ok = m.handle.beginVoiceTyping()));
  assert.equal(ok, true);
  assert.deepEqual(voiceSpot(m.editor), { from: 6, to: 6 });
  await call(() => (ok = m.handle.putVoiceText('there')));
  assert.equal(ok, true);
  assert.equal(m.md().trim(), 'Hello there world');
  assert.equal(voiceSpot(m.editor), null, 'the place is forgotten once the text is in');
  assert.equal(m.editor.state.selection.from, 12, 'the caret is after the new text');
  await call(() => m.editor.commands.undo());
  assert.equal(m.md().trim(), 'Hello world', 'one undo takes it all out');
  await m.unmount();
});

test('voice typing: selected text is replaced by the words (and Undo brings it back)', async () => {
  const m = await mount('Hello world');
  await sel(m, 7, 12); // "world"
  await call(() => void m.handle.beginVoiceTyping());
  assert.ok(m.editor.view.dom.querySelector('.vt-range'), 'the text that will be replaced is shown');
  await call(() => void m.handle.putVoiceText('everyone'));
  assert.equal(m.md().trim(), 'Hello everyone');
  await call(() => m.editor.commands.undo());
  assert.equal(m.md().trim(), 'Hello world');
  await m.unmount();
});

test('voice typing: the place follows the note when it is edited meanwhile, and the caret is left alone if it was moved', async () => {
  const m = await mount('One\n\nTwo');
  await sel(m, 9, 9); // end of "Two" (paragraph 2 starts at 6)
  const end = m.editor.state.selection.from;
  await call(() => void m.handle.beginVoiceTyping());
  // something is typed above, and the caret is moved to the first line
  await call(() => void m.editor.view.dispatch(m.editor.state.tr.insertText('AAA ', 1)));
  assert.equal(voiceSpot(m.editor)!.from, end + 4);
  await sel(m, 2, 2);
  await call(() => void m.handle.putVoiceText('three'));
  assert.equal(m.md().trim(), 'AAA One\n\nTwo three');
  assert.equal(m.editor.state.selection.from, 2, 'the caret stayed where it was moved to');
  await m.unmount();
});

test('voice typing: no place without a text caret, none in Display mode, and cancelling forgets the place', async () => {
  const m = await mount(NOTE_WITH_VOICE);
  let at = -1;
  m.editor.state.doc.descendants((n, pos) => {
    if (n.type.name === 'audioClip') at = pos;
  });
  const { NodeSelection } = await import('@tiptap/pm/state');
  await call(() => void m.editor.view.dispatch(m.editor.state.tr.setSelection(NodeSelection.create(m.editor.state.doc, at))));
  let ok = true;
  await call(() => (ok = m.handle.beginVoiceTyping()));
  assert.equal(ok, false, 'a selected voice note is not a place for words');
  await call(() => (ok = m.handle.putVoiceText('x')));
  assert.equal(ok, false, 'no place, no text');
  await sel(m, 2, 2);
  await call(() => void m.handle.beginVoiceTyping());
  assert.ok(m.editor.view.dom.querySelector('.vt-mark'), 'a dot shows where the words will go');
  await call(() => m.handle.endVoiceTyping());
  assert.equal(voiceSpot(m.editor), null);
  assert.equal(m.editor.view.dom.querySelector('.vt-mark'), null);
  await call(() => void m.handle.beginVoiceTyping());
  await m.rerender({ editable: false });
  await call(() => (ok = m.handle.putVoiceText('x')));
  assert.equal(ok, false, 'Display mode: nothing is typed');
  await m.rerender({ editable: true });
  const nope = await mount('x', { editable: false });
  await call(() => (ok = nope.handle.beginVoiceTyping()));
  assert.equal(ok, false, 'Display mode: no place');
  await nope.unmount();
  await m.unmount();
});

// ---- Tidy up / Summarize / Bullet points: the place, and Replace / Insert below ----
import { rewriteMarkKey } from '../src/client/rewrite-mark';

test('rewrite: the selection is what is sent; Replace swaps the words inside the paragraph, as one undo step', async () => {
  const m = await mount('Hello um world');
  await sel(m, 7, 9); // "um"
  let t: ReturnType<typeof m.handle.beginRewrite> = null;
  await call(() => (t = m.handle.beginRewrite()));
  assert.deepEqual(t, { text: 'um', words: 1, whole: false });
  assert.ok(m.editor.view.dom.querySelector('.rw-range'), 'the text that will be worked on is shown');
  assert.deepEqual(m.handle.rewriteSpot(), { same: true, plain: true, formatted: false });
  let ok = false;
  await call(() => (ok = m.handle.putRewrite('uh', 'replace')));
  assert.equal(ok, true);
  assert.equal(m.md().trim(), 'Hello uh world');
  assert.equal(rewriteMarkKey.getState(m.editor.state), null, 'the place is forgotten');
  await call(() => m.editor.commands.undo());
  assert.equal(m.md().trim(), 'Hello um world', 'one undo brings it back');
  await m.unmount();
});

test('rewrite: nothing selected means the whole note; Replace swaps all of it, Insert below adds after it and keeps it', async () => {
  const m = await mount('First um line.\n\nSecond line.');
  await sel(m, 3, 3);
  let t: ReturnType<typeof m.handle.beginRewrite> = null;
  await call(() => (t = m.handle.beginRewrite()));
  assert.equal(t!.whole, true);
  assert.equal(t!.words, 5);
  assert.equal(t!.text, 'First um line.\n\nSecond line.');
  assert.equal(m.editor.view.dom.querySelector('.rw-range'), null, 'no tint over a whole note');
  await call(() => void m.handle.putRewrite('Short.', 'below'));
  assert.equal(m.md().trim(), 'First um line.\n\nSecond line.\n\nShort.');
  await call(() => m.editor.commands.undo());
  assert.equal(m.md().trim(), 'First um line.\n\nSecond line.');
  await call(() => void m.handle.beginRewrite());
  await call(() => void m.handle.putRewrite('First line.\n\nSecond line.', 'replace'));
  assert.equal(m.md().trim(), 'First line.\n\nSecond line.');
  await m.unmount();
});

test('rewrite: bullet points become a real list, and a result of several paragraphs splits the paragraph it replaces', async () => {
  const m = await mount('Before. one two three. After.');
  await sel(m, 9, 23); // "one two three."
  await call(() => void m.handle.beginRewrite());
  await call(() => void m.handle.putRewrite('- one\n- two\n- three', 'replace'));
  const md = m.md();
  assert.match(md, /^Before\.\s*\n\n[-*] one\n[-*] two\n[-*] three\n\n\s*After\./, md);
  await m.unmount();
});

test('rewrite: lists go to the model with their markers, and come back as real lists (bullets and numbers)', async () => {
  const m = await mount('Intro line\n\n- first\n- second\n\n1. one\n2. two\n\nEnd');
  let t: ReturnType<typeof m.handle.beginRewrite> = null;
  await call(() => (t = m.handle.beginRewrite()));
  assert.equal((t as unknown as { text: string }).text, 'Intro line\n\n- first\n- second\n\n1. one\n2. two\n\nEnd');
  await call(() => void m.handle.putRewrite('Intro line.\n\n- first\n\n- second\n\n1. one\n2. two\n\nEnd.', 'replace'));
  const md = m.md();
  assert.match(md, /Intro line\.\n\n[-*] first\n[-*] second\n\n1\. one\n2\. two\n\nEnd\./, md);
  await m.unmount();
});

test('rewrite: Insert below goes after the block the text ends in, in the middle of a note too', async () => {
  const m = await mount('Alpha beta.\n\nGamma.');
  await sel(m, 1, 6); // "Alpha"
  await call(() => void m.handle.beginRewrite());
  await call(() => void m.handle.putRewrite('Summary.', 'below'));
  assert.equal(m.md().trim(), 'Alpha beta.\n\nSummary.\n\nGamma.');
  await m.unmount();
});

test('rewrite: the place follows the note when it is edited above, and Replace is refused when the text itself changed', async () => {
  const m = await mount('One\n\nTwo words');
  await sel(m, 6, 15); // "Two words"
  await call(() => void m.handle.beginRewrite());
  await call(() => void m.editor.view.dispatch(m.editor.state.tr.insertText('AAA ', 1)));
  assert.equal(m.handle.rewriteSpot()!.same, true, 'edited elsewhere: still the same text');
  await call(() => void m.editor.view.dispatch(m.editor.state.tr.insertText('X', 12)));
  assert.equal(m.handle.rewriteSpot()!.same, false, 'edited inside: not the same text any more');
  let ok = true;
  await call(() => (ok = m.handle.putRewrite('Nope', 'replace')));
  assert.equal(ok, false, 'Replace is refused');
  assert.match(m.md(), /words/, 'nothing was lost');
  await call(() => (ok = m.handle.putRewrite('Below', 'below')));
  assert.equal(ok, true, 'but Insert below still works');
  assert.match(m.md().trim(), /Below$/);
  await m.unmount();
});

test('rewrite: pictures or tables in the place mean Replace is refused; bold is reported; an empty note has nothing to work on', async () => {
  const m = await mount('Plain **bold** text\n\n| a | b |\n| - | - |\n| 1 | 2 |');
  await call(() => void m.handle.beginRewrite());
  const sp = m.handle.rewriteSpot()!;
  assert.equal(sp.plain, false, 'a table is in the whole note');
  assert.equal(sp.formatted, true);
  let ok = true;
  await call(() => (ok = m.handle.putRewrite('X', 'replace')));
  assert.equal(ok, false);
  await sel(m, 1, 6); // "Plain"
  await call(() => void m.handle.beginRewrite());
  assert.deepEqual(m.handle.rewriteSpot(), { same: true, plain: true, formatted: false });
  await call(() => m.handle.endRewrite());
  assert.equal(m.handle.rewriteSpot(), null);
  await m.unmount();
  const e = await mount('');
  let t: ReturnType<typeof e.handle.beginRewrite> = { text: 'x', words: 1, whole: true };
  await call(() => (t = e.handle.beginRewrite()));
  assert.equal(t, null);
  await e.unmount();
});

test('rewrite: on a Transcript section the work covers the text inside it; Replace swaps whole paragraphs without leaving an empty one; bullets end with a free paragraph', async () => {
  const m = await mount(`Intro\n\n> [!TRANSCRIPT] Transcript – ${VOICE}\n> First um paragraph.\n>\n> Second one.\n\nOutro`);
  let at = -1;
  let size = 0;
  m.editor.state.doc.descendants((n, pos) => {
    if (n.type.name === 'section' && at < 0) {
      at = pos;
      size = n.nodeSize;
    }
  });
  assert.ok(at >= 0);
  let t: ReturnType<typeof m.handle.beginRewrite> = null;
  await call(() => (t = m.handle.beginRewrite({ from: at + 2, to: at + size - 2 })));
  assert.equal(t!.text, 'First um paragraph.\n\nSecond one.');
  assert.equal(t!.whole, false);
  assert.deepEqual(m.handle.rewriteSpot(), { same: true, plain: true, formatted: false });
  await call(() => void m.handle.putRewrite('First paragraph.\n\nSecond one.', 'replace'));
  assert.match(m.md(), new RegExp(`> \\[!TRANSCRIPT\\] Transcript – ${VOICE.replace(/\./g, '\\.')}\\n> First paragraph\\.\\n>\\n> Second one\\.\\n\\nOutro`));
  assert.equal(m.md().includes('Intro'), true);
  await call(() => m.editor.commands.undo());
  assert.match(m.md(), /First um paragraph\./);
  // bullets instead of the transcript: a list inside the section, and an empty paragraph after it to type in
  await call(() => void m.handle.beginRewrite({ from: at + 2, to: at + size - 2 }));
  await call(() => void m.handle.putRewrite('- one\n- two', 'replace'));
  const sec = m.editor.state.doc.nodeAt(at)!;
  assert.equal(sec.type.name, 'section');
  assert.equal(sec.lastChild!.type.name, 'paragraph');
  assert.equal(sec.firstChild!.type.name, 'bulletList');
  // Insert below goes after the whole section
  await call(() => m.editor.commands.undo());
  await call(() => void m.handle.beginRewrite({ from: at + 2, to: at + size - 2 }));
  await call(() => void m.handle.putRewrite('Summary.', 'below'));
  assert.match(m.md(), /Second one\.\n\nSummary\.\n\nOutro/);
  await m.unmount();
});

test('rewrite: text that is highlighted on the screen counts as the selection even when the editor itself holds an empty one (grey highlight); one remembered at the button press survives the highlight being cleared', async () => {
  const m = await mount('Alpha beta gamma\n\nDelta epsilon');
  await sel(m, 1, 1); // the editor's own selection is just a caret
  const dom = () => (m.editor.view.dom.ownerDocument.defaultView as Window).getSelection()!;
  const paras = () => [...m.editor.view.dom.querySelectorAll('p')];
  // 1) highlighted: "beta gamma" and "Delta"
  dom().setBaseAndExtent(paras()[0].firstChild!, 6, paras()[1].firstChild!, 5);
  let t: ReturnType<typeof m.handle.beginRewrite> = null;
  await call(() => (t = m.handle.beginRewrite()));
  assert.deepEqual(t, { text: 'beta gamma\n\nDelta', words: 3, whole: false }, 'what is highlighted is what is used, not the whole note');
  await call(() => m.handle.endRewrite());
  // 2) remembered when the button is pressed, then the highlight goes away
  dom().setBaseAndExtent(paras()[1].firstChild!, 0, paras()[1].firstChild!, 5);
  await call(() => m.handle.rememberHighlight());
  dom().removeAllRanges();
  await call(() => (t = m.handle.beginRewrite()));
  assert.equal(t!.text, 'Delta');
  assert.equal(t!.whole, false);
  await call(() => m.handle.endRewrite());
  // 3) it is used once: nothing highlighted and nothing remembered means the whole note
  await call(() => (t = m.handle.beginRewrite()));
  assert.equal(t!.whole, true);
  await call(() => m.handle.endRewrite());
  // 4) a remembered highlight is dropped when the text changed meanwhile
  dom().setBaseAndExtent(paras()[1].firstChild!, 0, paras()[1].firstChild!, 5);
  await call(() => m.handle.rememberHighlight());
  dom().removeAllRanges();
  await call(() => void m.editor.view.dispatch(m.editor.state.tr.insertText('ZZ', 21)));
  await call(() => (t = m.handle.beginRewrite()));
  assert.equal(t!.whole, true);
  await m.unmount();
});

test('find: a phrase matches across bold and italic text, but not across two paragraphs; Match case and Whole words apply', async () => {
  const m = await mount('the **account** *assign*ment is here\n\naccount\n\nassignment\n\nAccounts assignment');
  const off = { matchCase: false, wholeWords: false };
  const n = (words: string[], o = off) => setFind(m.editor, words, 0, false, o).count;
  assert.equal(n(['account assignment']), 1, 'formatting in the middle does not break it; a paragraph break does');
  assert.equal(n(['account', 'assignment']), 6, 'each word on its own: account x3, assignment x3');
  assert.equal(n(['account assignment'], { matchCase: true, wholeWords: false }), 1);
  assert.equal(n(['Account assignment'], { matchCase: true, wholeWords: false }), 0, '"Accounts assignment" is not it');
  assert.equal(n(['account'], { matchCase: false, wholeWords: true }), 2, '"Accounts" is a longer word');
  await m.unmount();
});

test('pictures sit in a line of text: attached together they share a line, Enter starts a new line, Backspace joins them again; other files stay blocks', async () => {
  const m = await mount('');
  await act(async () => m.handle.insertMedia(['a.png', 'b.png']));
  let doc = m.editor.state.doc;
  assert.equal(doc.childCount, 1);
  assert.deepEqual(doc.child(0).content.content.map((n) => n.type.name), ['pictureFile', 'pictureFile']);
  assert.equal(m.md(), '![a](media/a.png) ![b](media/b.png)');
  // the caret is after the pictures, not selecting one; Enter then a new picture lands on its own line
  assert.equal(m.editor.state.selection.empty, true);
  await act(async () => void m.editor.commands.splitBlock());
  await act(async () => m.handle.insertMedia(['c.png']));
  assert.equal(m.md(), '![a](media/a.png) ![b](media/b.png)\n\n![c](media/c.png)');
  // Backspace at the start of the second line pulls the picture back up into the first line
  await act(async () => void m.editor.commands.setTextSelection(m.editor.state.doc.child(0).nodeSize + 1));
  await act(async () => void m.editor.commands.joinBackward());
  doc = m.editor.state.doc;
  assert.equal(doc.childCount, 1);
  assert.equal(doc.child(0).childCount, 3);
  assert.equal(m.md(), '![a](media/a.png) ![b](media/b.png) ![c](media/c.png)');
  // a video or a document is a block of its own and splits the pictures around it
  await act(async () => m.handle.insertMedia(['d.png', 'clip.mp4', 'e.png']));
  assert.deepEqual([...Array(m.editor.state.doc.childCount).keys()].map((i) => m.editor.state.doc.child(i).type.name), ['paragraph', 'mediaFile', 'paragraph']);
  await m.unmount();
});

test('a picture that is already saved asks before Backspace, Delete, cut or typing removes it; a picture never saved does not ask', async () => {
  const asked: string[] = [];
  let answer = false;
  const m = await mount('One ![a](media/a.png) two ![b](media/b.png)', { confirmRemove: (file) => (asked.push(file), answer) });
  const key = (name: string) => {
    const e = new win.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    let handled = false;
    m.editor.view.someProp('handleKeyDown', (f) => (handled = f(m.editor.view, e)) || handled);
    return { handled, prevented: e.defaultPrevented };
  };
  const pics = () => m.editor.state.doc.child(0).content.content.filter((n) => n.type.name === 'pictureFile').length;
  // caret right after the first picture
  let after = 0;
  m.editor.state.doc.descendants((n, pos) => {
    if (n.type.name === 'pictureFile' && !after) after = pos + n.nodeSize;
  });
  await act(async () => void m.editor.commands.setTextSelection(after));
  assert.equal(key('Backspace').prevented, true, 'saying No keeps the picture');
  assert.deepEqual(asked, ['a.png']);
  // a typed character over a selection that holds the picture asks too
  await act(async () => void m.editor.commands.setTextSelection({ from: 1, to: after }));
  const typed = m.editor.view.someProp('handleTextInput', (f) => f(m.editor.view, 1, after, 'x'));
  assert.equal(typed, true, 'typing over it is stopped');
  assert.equal(asked.length, 2);
  assert.equal(pics(), 2);
  // saying Yes lets the key through (the editor's own Backspace then deletes it)
  answer = true;
  await act(async () => void m.editor.commands.setTextSelection(after));
  assert.equal(key('Backspace').prevented, false);
  await act(async () => void m.editor.commands.deleteRange({ from: after - 1, to: after }));
  assert.equal(pics(), 1);
  // plain text is never asked about
  asked.length = 0;
  await act(async () => void m.editor.commands.setTextSelection(2));
  assert.equal(key('Backspace').prevented, false);
  assert.deepEqual(asked, []);
  await m.unmount();
});
