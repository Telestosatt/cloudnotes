/**
 * Folding of headings, for looking only: a ▾ / ▸ arrow beside each top-level heading hides the blocks under it up to
 * the next heading of the same or a higher level. Nothing in the note changes (no text, no Markdown, no "unsaved"):
 * the hidden blocks are only given a style, so saving, search, export and printing all still see the whole note.
 *
 * Folded headings are remembered by position (moved along with edits). A fold that no longer points at a heading is dropped.
 * A section opens by itself when the caret gets into it, or when Find, the table of contents or a bookmark link goes to it.
 */
import type { Editor } from '@tiptap/core';
import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { revealCodeAt } from './code-block';
import { revealSectionAt } from './section';

/** A folded heading as it can be remembered between visits: the n-th top-level heading and its text. */
export interface FoldSig {
  i: number;
  t: string;
}

interface FoldState {
  /** Start positions of the folded headings. */
  folded: number[];
  deco: DecorationSet;
}

type FoldMeta = { toggle: number } | { set: number[] } | { all: boolean } | { reveal: number };

export const foldKey = new PluginKey<FoldState>('headingFold');

interface Block {
  node: PMNode;
  pos: number;
}
const blocksOf = (doc: PMNode): Block[] => {
  const out: Block[] = [];
  doc.forEach((node, pos) => out.push({ node, pos }));
  return out;
};
const levelOf = (n: PMNode) => Number(n.attrs.level) || 1;
const isHeading = (n: PMNode) => n.type.name === 'heading';
/** A blank line: a paragraph with nothing in it. It is hidden with its section but not counted. */
const isBlank = (n: PMNode) => n.type.name === 'paragraph' && n.content.size === 0;

/** Index (in `blocks`) one past the last block that belongs to the heading at `i`. */
function sectionEnd(blocks: Block[], i: number): number {
  const level = levelOf(blocks[i].node);
  let j = i + 1;
  while (j < blocks.length && !(isHeading(blocks[j].node) && levelOf(blocks[j].node) <= level)) j++;
  return j;
}

/** The part of the document that a folded heading hides: [from, to), or null when it has nothing under it. */
function hiddenRange(doc: PMNode, pos: number): { from: number; to: number; count: number } | null {
  const blocks = blocksOf(doc);
  const i = blocks.findIndex((b) => b.pos === pos);
  if (i < 0 || !isHeading(blocks[i].node)) return null;
  const j = sectionEnd(blocks, i);
  if (j === i + 1) return null;
  const last = blocks[j - 1];
  return { from: blocks[i + 1].pos, to: last.pos + last.node.nodeSize, count: j - i - 1 };
}

function build(doc: PMNode, folded: ReadonlySet<number>, toggleDom: (pos: number) => HTMLElement): DecorationSet {
  const blocks = blocksOf(doc);
  const decos: Decoration[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!isHeading(b.node)) continue;
    const j = sectionEnd(blocks, i);
    let n = 0;
    for (let m = i + 1; m < j; m++) if (!isBlank(blocks[m].node)) n++;
    if (n === 0) continue; // nothing but blank lines under it: nothing to fold
    const closed = folded.has(b.pos);
    decos.push(
      Decoration.widget(b.pos + 1, () => toggleDom(b.pos), { side: -1, key: `fold-${b.pos}-${closed ? 1 : 0}`, stopEvent: () => true, ignoreSelection: true }),
    );
    if (closed) {
      decos.push(Decoration.node(b.pos, b.pos + b.node.nodeSize, { class: 'cn-fold-closed', 'data-hidden': `${n} ${n === 1 ? 'block' : 'blocks'} hidden` }));
      for (let m = i + 1; m < j; m++) decos.push(Decoration.node(blocks[m].pos, blocks[m].pos + blocks[m].node.nodeSize, { class: 'cn-folded' }));
    }
  }
  return DecorationSet.create(doc, decos);
}

/** Folded headings that are still headings, once each, in document order. */
function valid(doc: PMNode, list: number[]): number[] {
  const set = new Set<number>();
  for (const p of list) {
    const n = p >= 0 && p <= doc.content.size ? doc.nodeAt(p) : null;
    if (n && isHeading(n) && doc.resolve(p).depth === 0) set.add(p);
  }
  return [...set].sort((a, b) => a - b);
}

/** Opens every folded heading whose hidden part contains `pos` (or `to`). */
function revealed(doc: PMNode, folded: number[], from: number, to = from): number[] {
  return folded.filter((p) => {
    const r = hiddenRange(doc, p);
    return !(r && ((from >= r.from && from < r.to) || (to >= r.from && to < r.to)));
  });
}

export const HeadingFold = Extension.create<{ onChange?: (folds: FoldSig[]) => void; initial?: () => FoldSig[] }>({
  name: 'headingFold',
  addProseMirrorPlugins() {
    const opts = this.options;
    return [
      new Plugin<FoldState>({
        key: foldKey,
        state: {
          init: (_c, state) => {
            const folded = matchSigs(state.doc, opts.initial?.() ?? []);
            return { folded, deco: build(state.doc, new Set(folded), (pos) => toggleButton(folded.includes(pos), pos)) };
          },
          apply(tr, prev, _old, state) {
            let folded = prev.folded;
            let changed = false;
            if (tr.docChanged) {
              folded = folded.map((p) => tr.mapping.map(p));
              changed = true;
            }
            const meta = tr.getMeta(foldKey) as FoldMeta | undefined;
            if (meta) {
              changed = true;
              if ('toggle' in meta) folded = folded.includes(meta.toggle) ? folded.filter((p) => p !== meta.toggle) : [...folded, meta.toggle];
              else if ('set' in meta) folded = meta.set;
              else if ('all' in meta) {
                folded = meta.all ? blocksOf(tr.doc).filter((b, i, all) => isHeading(b.node) && sectionEnd(all, i) > i + 1).map((b) => b.pos) : [];
              } else folded = revealed(tr.doc, folded, meta.reveal);
            } else if (tr.selectionSet || tr.docChanged) {
              // the caret got into a folded part (typing, arrow keys, a click): open it
              const open = revealed(tr.doc, folded, state.selection.from, state.selection.to);
              if (open.length !== folded.length) {
                folded = open;
                changed = true;
              }
            }
            if (!changed) return prev;
            folded = valid(tr.doc, folded);
            const set = new Set(folded);
            return {
              folded,
              deco: build(tr.doc, set, (pos) => toggleButton(set.has(pos), pos)),
            };
          },
        },
        props: {
          decorations: (state) => foldKey.getState(state)?.deco ?? DecorationSet.empty,
        },
        view: () => ({
          update: (view, prev) => {
            const a = foldKey.getState(prev)?.folded ?? [];
            const b = foldKey.getState(view.state)?.folded ?? [];
            if (!opts.onChange) return;
            if (a.length === b.length && a.every((p, i) => p === b[i]) && prev.doc === view.state.doc) return;
            if (a.length === 0 && b.length === 0) return;
            opts.onChange(sigsOf(view.state.doc, b));
          },
        }),
      }),
    ];
  },
});

function toggleButton(closed: boolean, pos: number): HTMLElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'cn-fold-btn';
  b.contentEditable = 'false';
  b.tabIndex = -1;
  b.textContent = closed ? '▸' : '▾';
  b.setAttribute('aria-expanded', String(!closed));
  b.setAttribute('aria-label', closed ? 'Unfold this section' : 'Fold this section');
  b.title = closed ? 'Unfold this section' : 'Fold this section';
  b.dataset.foldPos = String(pos);
  return b;
}

/** The click on a ▾ / ▸ (set up once on the editor's element). */
export function foldClickHandler(editor: Editor) {
  const view = editor.view;
  const onDown = (e: Event) => {
    if ((e.target as HTMLElement | null)?.closest?.('.cn-fold-btn')) e.preventDefault(); // keeps the caret and focus where they are
  };
  const onClick = (e: Event) => {
    const btn = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('.cn-fold-btn');
    if (!btn) return;
    e.preventDefault();
    const pos = Number(btn.dataset.foldPos);
    if (!Number.isFinite(pos)) return;
    toggleFold(editor, pos);
  };
  view.dom.addEventListener('mousedown', onDown);
  view.dom.addEventListener('click', onClick);
  return () => {
    view.dom.removeEventListener('mousedown', onDown);
    view.dom.removeEventListener('click', onClick);
  };
}

/** Folds or unfolds one heading; a caret that would end up in the hidden part moves to the end of the heading. */
export function toggleFold(editor: Editor, pos: number) {
  const { state, view } = editor;
  const st = foldKey.getState(state);
  if (!st) return;
  const tr = state.tr.setMeta(foldKey, { toggle: pos } satisfies FoldMeta).setMeta('addToHistory', false);
  if (!st.folded.includes(pos)) {
    const r = hiddenRange(state.doc, pos);
    const node = state.doc.nodeAt(pos);
    if (r && node && state.selection.from >= r.from && state.selection.from < r.to) tr.setSelection(Selection.near(tr.doc.resolve(pos + node.nodeSize - 1), -1));
  }
  view.dispatch(tr);
}

export function foldAll(editor: Editor, on: boolean) {
  const tr = editor.state.tr.setMeta(foldKey, { all: on } satisfies FoldMeta).setMeta('addToHistory', false);
  if (on) {
    // keep the caret out of the hidden parts: put it at the end of its section's heading
    const blocks = blocksOf(tr.doc);
    const at = [...blocks].reverse().find((b) => b.pos <= tr.selection.from && isHeading(b.node));
    if (at) tr.setSelection(Selection.near(tr.doc.resolve(at.pos + at.node.nodeSize - 1), -1));
  }
  editor.view.dispatch(tr);
}

/** Opens whatever hides `pos` (used before Find, the table of contents or a bookmark link scrolls there). */
export function revealPos(editor: Editor, pos: number) {
  revealSectionAt(editor, pos); // a collapsible section around it
  revealCodeAt(editor, pos); // a folded code block
  const st = foldKey.getState(editor.state);
  if (!st || st.folded.length === 0) return;
  editor.view.dispatch(editor.state.tr.setMeta(foldKey, { reveal: pos } satisfies FoldMeta).setMeta('addToHistory', false));
}

function sigsOf(doc: PMNode, folded: number[]): FoldSig[] {
  const heads = blocksOf(doc).filter((b) => isHeading(b.node));
  const out: FoldSig[] = [];
  heads.forEach((h, i) => {
    if (folded.includes(h.pos)) out.push({ i, t: h.node.textContent.slice(0, 120) });
  });
  return out;
}

/** The folded headings as {n-th heading, text}, for remembering. */
export function foldSigs(editor: Editor): FoldSig[] {
  return sigsOf(editor.state.doc, foldKey.getState(editor.state)?.folded ?? []);
}

/** Positions for remembered folds: a fold is used only when the n-th heading still has the same text. */
function matchSigs(doc: PMNode, sigs: FoldSig[]): number[] {
  if (sigs.length === 0) return [];
  const heads = blocksOf(doc).filter((b) => isHeading(b.node));
  const out: number[] = [];
  for (const s of sigs) {
    const h = heads[s.i];
    if (h && h.node.textContent.slice(0, 120) === s.t) out.push(h.pos);
  }
  return out;
}

export const hasFolds = (editor: Editor) => (foldKey.getState(editor.state)?.folded.length ?? 0) > 0;
