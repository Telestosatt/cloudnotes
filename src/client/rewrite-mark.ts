/**
 * Tidy up / Summarize / Bullet points, the editor side: finds the text to work on (the selection, a Transcript section, or the
 * whole note), remembers where it is while the note is edited meanwhile, and finally puts the result in: instead of the text, or
 * below it. Nothing here changes the note until one of those two is called; each is one undo step.
 */
import { Extension, type Editor } from '@tiptap/core';
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { countWords } from '../shared/rewrite';

interface Spot {
  from: number;
  to: number;
  /** The text that was sent: Replace is only allowed while the place still holds exactly this. */
  text: string;
  whole: boolean;
}

export const rewriteMarkKey = new PluginKey<Spot | null>('rewriteMark');

export const RewriteMark = Extension.create({
  name: 'rewriteMark',
  addProseMirrorPlugins() {
    return [
      new Plugin<Spot | null>({
        key: rewriteMarkKey,
        state: {
          init: () => null,
          apply(tr, value) {
            const meta = tr.getMeta(rewriteMarkKey) as { set: Spot | null } | undefined;
            if (meta) return meta.set;
            if (value && tr.docChanged) return { ...value, from: tr.mapping.map(value.from, -1), to: tr.mapping.map(value.to, 1) };
            return value;
          },
        },
        props: {
          decorations(state) {
            const s = rewriteMarkKey.getState(state);
            if (!s || s.whole || s.from >= s.to) return null;
            return DecorationSet.create(state.doc, [Decoration.inline(s.from, s.to, { class: 'rw-range' })]);
          },
        },
      }),
    ];
  },
});

export interface RewriteTarget {
  text: string;
  words: number;
  /** Nothing was selected: it is the whole note. */
  whole: boolean;
}

/** Block nodes whose text can be swapped for plain paragraphs and bullets without losing anything but formatting. */
const PLAIN = new Set(['doc', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'text', 'hardBreak']);

/**
 * The text of a range as it goes to the model: one block per paragraph (blank line between), and list items keep their markers ("- " for
 * bullets, "1. " for numbers) on their own lines, so the model can see the lists and keep them.
 */
export function textOf(doc: PMNode, from: number, to: number): string {
  let out = '';
  let prevList = '';
  doc.nodesBetween(from, to, (node, pos, parent, index) => {
    if (!node.isTextblock) return true;
    const a = Math.max(from, pos + 1);
    const b = Math.min(to, pos + 1 + node.content.size);
    const t = doc.textBetween(a, b, '', '\n');
    if (!t.trim()) return false;
    let mark = '';
    let kind = '';
    const $p = doc.resolve(pos);
    if (parent?.type.name === 'listItem' && index === 0) {
      const list = $p.node($p.depth - 1);
      kind = list?.type.name === 'orderedList' ? 'orderedList' : 'bulletList';
      mark = kind === 'orderedList' ? `${(Number(list.attrs.start) || 1) + $p.index($p.depth - 1)}. ` : '- ';
    } else if (parent?.type.name === 'listItem') kind = prevList; // the next paragraph of an item
    out += (out ? (kind && kind === prevList ? '\n' : '\n\n') : '') + mark + t;
    prevList = kind;
    return false;
  });
  return out.trim();
}

/** A selection without the spaces at its ends, so Replace never swallows the space between words. */
function withoutEdgeSpace(doc: PMNode, from: number, to: number): { from: number; to: number } {
  while (from < to && /\s/.test(doc.textBetween(from, from + 1, '\n', '\n'))) from++;
  while (to > from && /\s/.test(doc.textBetween(to - 1, to, '\n', '\n'))) to--;
  return { from, to };
}

/**
 * What is highlighted on the screen, when the editor itself has not (yet) taken it as its selection (the editor ignores selection
 * changes while it does not have the focus: the text then shows grey). Null when nothing is highlighted inside the note.
 */
function highlightedRange(editor: Editor): { from: number; to: number } | null {
  const { view } = editor;
  try {
    const d = (view.root as Document).getSelection?.() ?? window.getSelection();
    if (!d || d.rangeCount === 0 || d.isCollapsed || !d.anchorNode || !d.focusNode) return null;
    if (!view.dom.contains(d.anchorNode) || !view.dom.contains(d.focusNode)) return null;
    const a = view.posAtDOM(d.anchorNode, d.anchorOffset);
    const b = view.posAtDOM(d.focusNode, d.focusOffset);
    const from = Math.max(0, Math.min(a, b));
    const to = Math.min(view.state.doc.content.size, Math.max(a, b));
    return from < to ? { from, to } : null;
  } catch {
    return null;
  }
}

/** The highlighted text as it was when the toolbar button was pressed (pressing it may clear the highlight before the choice is made). */
const remembered = new WeakMap<Editor, { from: number; to: number; text: string; at: number }>();

/** Called the moment the Tidy up button is pressed. */
export function rememberHighlight(editor: Editor) {
  if (editor.isDestroyed) return;
  const sel = editor.state.selection;
  const h = !sel.empty ? { from: sel.from, to: sel.to } : highlightedRange(editor);
  if (h) remembered.set(editor, { ...h, text: textOf(editor.state.doc, h.from, h.to), at: Date.now() });
  else remembered.delete(editor);
}

/** What was highlighted when the button was pressed, if it is still there unchanged and the press was just now. */
function rememberedRange(editor: Editor): { from: number; to: number } | null {
  const r = remembered.get(editor);
  remembered.delete(editor);
  if (!r || Date.now() - r.at > 20000) return null;
  const size = editor.state.doc.content.size;
  if (r.to > size || textOf(editor.state.doc, r.from, r.to) !== r.text) return null;
  return { from: r.from, to: r.to };
}

/**
 * Marks the place and returns what is there: `scope` (a Transcript section's inside) when given, else the selection, else the whole
 * note. Null when there is no text at all.
 */
export function beginRewrite(editor: Editor, scope?: { from: number; to: number }): RewriteTarget | null {
  if (editor.isDestroyed) return null;
  const { state, view } = editor;
  const doc = state.doc;
  const sel = state.selection;
  const kept = rememberedRange(editor); // always read, so it cannot go stale
  let from: number;
  let to: number;
  let whole = false;
  const picked = scope ? null : !sel.empty ? { from: sel.from, to: sel.to } : (kept ?? highlightedRange(editor));
  if (scope) ({ from, to } = scope);
  else if (picked) ({ from, to } = withoutEdgeSpace(doc, picked.from, picked.to)); // the selection, or the text highlighted on the screen that the editor has not taken as its selection
  else {
    from = 0;
    to = doc.content.size;
    whole = true;
  }
  const text = textOf(doc, from, to);
  const words = countWords(text);
  if (!words) return null;
  view.dispatch(state.tr.setMeta(rewriteMarkKey, { set: { from, to, text, whole } }).setMeta('addToHistory', false));
  return { text, words, whole };
}

/** Forgets the place. */
export function endRewrite(editor: Editor) {
  if (editor.isDestroyed || !rewriteMarkKey.getState(editor.state)) return;
  editor.view.dispatch(editor.state.tr.setMeta(rewriteMarkKey, { set: null }).setMeta('addToHistory', false));
}

export interface RewriteSpot {
  /** The place still holds exactly the text that was sent. */
  same: boolean;
  /** It holds only text, lists and headings, so swapping it loses nothing but formatting. */
  plain: boolean;
  /** It has bold, links or other formatting that a replacement would drop. */
  formatted: boolean;
}

export function rewriteSpot(editor: Editor): RewriteSpot | null {
  if (editor.isDestroyed) return null;
  const s = rewriteMarkKey.getState(editor.state);
  if (!s) return null;
  const doc = editor.state.doc;
  const from = Math.min(s.from, doc.content.size);
  const to = Math.min(Math.max(s.to, from), doc.content.size);
  let plain = true;
  let formatted = false;
  doc.nodesBetween(from, to, (n, pos) => {
    if (pos < from && pos + n.nodeSize > to) return true; // a block that holds the whole place (a section, a table cell): only what is inside the place counts
    if (!PLAIN.has(n.type.name)) plain = false;
    if (n.isText && n.marks.length) formatted = true;
    return true;
  });
  return { same: textOf(doc, from, to) === s.text, plain, formatted };
}

/** The result as blocks: paragraphs split at blank lines, and runs of "- " lines as a bullet list. */
export function resultBlocks(editor: Editor, text: string): PMNode[] {
  const { schema } = editor.state;
  const para = (t: string) => schema.nodes.paragraph.create(null, t ? schema.text(t) : undefined);
  const out: PMNode[] = [];
  let run: string[] = [];
  let numbered = false;
  const flushList = () => {
    if (!run.length) return;
    const items = run.map((t) => schema.nodes.listItem.create(null, para(t)));
    const kind = numbered ? schema.nodes.orderedList : schema.nodes.bulletList;
    const last = out[out.length - 1];
    // list lines split by a blank line are still one list
    if (last && last.type === kind) out[out.length - 1] = kind.create(last.attrs, last.content.append(Fragment.from(items)));
    else out.push(kind.create(null, items));
    run = [];
  };
  for (const chunk of text.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
    let plain: string[] = [];
    const flushPlain = () => {
      if (plain.length) out.push(para(plain.join(' ')));
      plain = [];
    };
    for (const l of lines) {
      const m = /^(?:([-*•])|(\d+[.)]))\s+(.*)$/.exec(l);
      if (m) {
        flushPlain();
        const num = !!m[2];
        if (run.length && num !== numbered) flushList();
        numbered = num;
        run.push(m[3]);
      } else {
        flushList();
        plain.push(l);
      }
    }
    flushPlain();
  }
  flushList();
  return out.length ? out : [para(text.trim())];
}

/**
 * Puts the result in. 'replace': instead of the text (refused when the place changed or holds more than text). 'below': after the block
 * the place ends in, so nothing is lost. Returns false when it could not be done.
 */
export function putRewrite(editor: Editor, text: string, how: 'replace' | 'below'): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  const s = rewriteMarkKey.getState(editor.state);
  const spot = rewriteSpot(editor);
  if (!s || !spot) return false;
  const { state, view } = editor;
  const doc = state.doc;
  const from = Math.min(s.from, doc.content.size);
  const to = Math.min(Math.max(s.to, from), doc.content.size);
  const blocks = resultBlocks(editor, text);
  const tr = state.tr.setMeta(rewriteMarkKey, { set: null });
  if (how === 'below') {
    const $to = doc.resolve(to);
    const at = $to.depth > 0 ? $to.after(1) : to;
    tr.insert(at, blocks);
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(at + 1, tr.doc.content.size)), 1));
  } else {
    if (!spot.same || !spot.plain) return false;
    const single = blocks.length === 1 && blocks[0].type.name === 'paragraph';
    if (s.whole) {
      tr.replaceWith(0, doc.content.size, blocks);
    } else if (single && doc.resolve(from).parent.isTextblock && doc.resolve(to).parent === doc.resolve(from).parent) {
      // inside one paragraph: only the words change, the paragraph stays
      tr.insertText(blocks[0].textContent, from, to);
    } else {
      const $f = doc.resolve(from);
      const $t = doc.resolve(to);
      const wholeBlocks = $f.depth > 0 && $t.depth > 0 && $f.parentOffset === 0 && $t.parentOffset === $t.parent.content.size && $f.parent.isTextblock && $t.parent.isTextblock && $f.node($f.depth - 1) === $t.node($t.depth - 1);
      if (wholeBlocks) {
        // whole paragraphs (a Transcript's text, say): they are swapped for the new blocks, no empty paragraph is left behind
        const last = blocks[blocks.length - 1];
        const endsParent = $t.index($t.depth - 1) === $t.node($t.depth - 1).childCount - 1;
        tr.replaceWith($f.before(), $t.after(), endsParent && last.type.name !== 'paragraph' ? [...blocks, state.schema.nodes.paragraph.create()] : blocks);
      } else {
        tr.setSelection(TextSelection.create(doc, from, to)).replaceSelection(new Slice(Fragment.from(blocks), 0, 0));
      }
    }
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}
