/**
 * Collapsible sections: a titled box that holds any blocks (text, pictures, files, tables, other sections) and folds down to one
 * line. It is not a heading, so it never goes into the table of contents. In note.md it is `> [!SECTION] Title` followed by the
 * content as quoted lines (an inner section is quoted once more).
 *
 * Open or closed is for looking only, like folded headings: nothing in the note changes (no text, no Markdown, no "unsaved"); the
 * closed ones are remembered on this device by their number and title. A section opens by itself when the caret gets into it,
 * or when Find, the table of contents or a bookmark link goes to something inside it.
 */
import type { Editor } from '@tiptap/core';
import { Node } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { NodeRange } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import { findWrapping } from '@tiptap/pm/transform';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { mediaKind } from '../shared/media';
import type { FoldSig } from './heading-fold';
import { transcriptText } from './transcript-text';
import { REWRITE_LABELS, type RewriteMode } from '../shared/rewrite';

export const DEFAULT_SECTION_DEPTH = 5;
export const MAX_SECTION_DEPTH = 10;
const TITLE_MAX = 80;

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    section: {
      /** Wraps the selected blocks in a section, or (nothing selected) inserts an empty one and puts the caret in its title. */
      insertSection: () => ReturnType;
    };
  }
}

interface SectionState {
  /** Start positions of the closed sections. */
  closed: number[];
  deco: DecorationSet;
}
type SectionMeta = { toggle: number } | { all: boolean } | { reveal: number };

export const sectionKey = new PluginKey<SectionState>('sectionFold');

const isSection = (n: PMNode | null | undefined): n is PMNode => !!n && n.type.name === 'section';
const cleanTitle = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);

/** How many sections the nodes from depth 1 to `depth` of `$pos` are inside. */
function sectionsAbove($pos: { node: (d: number) => PMNode }, depth: number): number {
  let n = 0;
  for (let d = 1; d <= depth; d++) if (isSection($pos.node(d))) n++;
  return n;
}

/** How deep sections are nested inside `node` itself (0 when it holds none). */
function sectionDepthBelow(node: PMNode): number {
  let best = 0;
  node.forEach((child) => {
    const d = (isSection(child) ? 1 : 0) + sectionDepthBelow(child);
    if (d > best) best = d;
  });
  return best;
}

/** The sections the caret is inside. */
export function sectionDepthAtSelection(ed: Editor): number {
  const { $from } = ed.state.selection;
  return sectionsAbove($from, $from.depth);
}

/** All the sections of a document with their start positions, in document order. */
function allSections(doc: PMNode): { pos: number; node: PMNode }[] {
  const out: { pos: number; node: PMNode }[] = [];
  doc.descendants((node, pos) => {
    if (isSection(node)) out.push({ pos, node });
  });
  return out;
}

/** What is in a section, in a few words: its pictures, videos and files; otherwise how many blocks. */
export function describeSection(node: PMNode): string {
  let images = 0;
  let videos = 0;
  let files = 0;
  let blocks = 0;
  const walk = (n: PMNode, top: boolean) => {
    n.forEach((c) => {
      const t = c.type.name;
      if (t === 'mediaFile' || t === 'audioClip') {
        const k = t === 'audioClip' ? 'audio' : mediaKind(String(c.attrs.file ?? ''));
        if (k === 'image') images++;
        else if (k === 'video') videos++;
        else files++;
      }
      if (t === 'paragraph') c.forEach((ch) => void (ch.type.name === 'pictureFile' && images++));
      if (top && !(t === 'paragraph' && c.content.size === 0)) blocks++;
      if (t === 'section' || t === 'callout' || t === 'blockquote' || t.endsWith('List') || t === 'listItem' || t === 'taskItem') walk(c, false);
    });
  };
  walk(node, true);
  const parts: string[] = [];
  if (images) parts.push(`${images} ${images === 1 ? 'image' : 'images'}`);
  if (videos) parts.push(`${videos} ${videos === 1 ? 'video' : 'videos'}`);
  if (files) parts.push(`${files} ${files === 1 ? 'file' : 'files'}`);
  if (parts.length === 0) return blocks === 0 ? 'empty' : `${blocks} ${blocks === 1 ? 'block' : 'blocks'}`;
  return parts.join(' · ');
}

/** "3 paragraphs": what a transcript section holds. */
export function describeTranscript(node: PMNode): string {
  let n = 0;
  node.forEach((c) => {
    if (c.textContent.trim()) n++;
  });
  return `${n} ${n === 1 ? 'paragraph' : 'paragraphs'}`;
}

function build(doc: PMNode, closed: ReadonlySet<number>): DecorationSet {
  const decos: Decoration[] = [];
  for (const s of allSections(doc)) {
    if (closed.has(s.pos)) decos.push(Decoration.node(s.pos, s.pos + s.node.nodeSize, { class: 'is-closed' }));
  }
  return DecorationSet.create(doc, decos);
}

const validClosed = (doc: PMNode, list: number[]): number[] => {
  const set = new Set<number>();
  for (const p of list) {
    const n = p >= 0 && p < doc.content.size ? doc.nodeAt(p) : null;
    if (isSection(n)) set.add(p);
  }
  return [...set].sort((a, b) => a - b);
};

/** Opens every closed section that has `from` or `to` inside it. */
function revealed(doc: PMNode, closed: number[], from: number, to = from): number[] {
  return closed.filter((p) => {
    const n = doc.nodeAt(p);
    if (!n) return false;
    const end = p + n.nodeSize;
    return !((from > p && from < end) || (to > p && to < end));
  });
}

function sigsOf(doc: PMNode, closed: number[]): FoldSig[] {
  const out: FoldSig[] = [];
  allSections(doc).forEach((s, i) => {
    if (closed.includes(s.pos)) out.push({ i, t: String(s.node.attrs.title ?? '').slice(0, 120) });
  });
  return out;
}

/** Positions for remembered closed sections: used only when the n-th section still has the same title. */
function matchSigs(doc: PMNode, sigs: FoldSig[]): number[] {
  if (sigs.length === 0) return [];
  const all = allSections(doc);
  const out: number[] = [];
  for (const s of sigs) {
    const h = all[s.i];
    if (h && String(h.node.attrs.title ?? '').slice(0, 120) === s.t) out.push(h.pos);
  }
  return out;
}

export interface SectionOptions {
  /** The most levels sections may be nested (Settings). */
  maxDepth: () => number;
  /** Tells you why something was not done. */
  notify: (message: string) => void;
  /** Closed sections remembered for this note (applied when the editor is created). */
  initial: () => FoldSig[];
  /** The closed sections changed (view only: never an edit). */
  onChange: (closed: FoldSig[]) => void;
  /** "Transcribe again" on a transcript section that starts at this position. */
  onTranscribeAgain: (pos: number) => void;
  /** Tidy up / Summarize / Bullet points on the transcript section that starts at this position. */
  onRewrite: (pos: number, mode: RewriteMode) => void;
  /** Asked before a transcript section is removed; false cancels. */
  confirm: (message: string) => boolean;
}

const limitMessage = (max: number) => `Sections can only be nested ${max} ${max === 1 ? 'level' : 'levels'} deep (change it in Settings).`;

/** Puts the caret in the title box of the section that starts at `pos`. */
function focusTitle(editor: Editor, pos: number) {
  requestAnimationFrame(() => {
    if (editor.isDestroyed) return; // another note was opened in the meantime
    let dom: HTMLElement | null = null;
    try {
      dom = editor.view.nodeDOM(pos) as HTMLElement | null;
    } catch {
      return;
    }
    const box = dom?.querySelector<HTMLInputElement>(':scope > .rt-section-head .rt-section-title');
    if (box) {
      box.focus();
      box.select();
    }
  });
}

export const Section = Node.create<SectionOptions>({
  name: 'section',
  group: 'block',
  content: 'block+',
  defining: true,
  isolating: false,

  addOptions() {
    return { maxDepth: () => DEFAULT_SECTION_DEPTH, notify: () => undefined, initial: () => [], onChange: () => undefined, onTranscribeAgain: () => undefined, onRewrite: () => undefined, confirm: () => true };
  },

  addAttributes() {
    return {
      title: {
        default: '',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-section-title') ?? '',
      },
      /** '' for a normal section; 'transcript' for one made by the Transcribe button */
      kind: {
        default: '',
        parseHTML: (el: HTMLElement) => (el.getAttribute('data-section-kind') === 'transcript' ? 'transcript' : ''),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-section]' }];
  },

  /** The plain version (copy, print): the title is shown above the content by a style. */
  renderHTML({ node }) {
    const kind = node.attrs.kind === 'transcript' ? { 'data-section-kind': 'transcript' } : {};
    return ['div', { class: 'rt-section', 'data-section': '', 'data-section-title': String(node.attrs.title ?? ''), ...kind }, 0];
  },

  addCommands() {
    const opts = this.options;
    const editor = this.editor;
    return {
      insertSection:
        () =>
        ({ tr, dispatch, state }) => {
          const max = Math.min(MAX_SECTION_DEPTH, Math.max(1, opts.maxDepth()));
          const type = state.schema.nodes.section;
          const sel = tr.selection;
          const { $from, $to } = sel;
          for (let d = $from.depth; d > 0; d--) {
            if ($from.node(d).type.name === 'table') {
              opts.notify('A section can’t go inside a table. Put it above or below the table.');
              return false;
            }
          }

          if (sel.empty) {
            // nothing selected: a new empty section where the caret is (in place of an empty line, otherwise right after the line)
            const para = $from.parent;
            const blank = para.type.name === 'paragraph' && para.content.size === 0;
            let at = -1;
            let depthHere = 0;
            for (let d = $from.depth - 1; d >= 0; d--) {
              const idx = blank && d === $from.depth - 1 ? $from.index(d) : $from.indexAfter(d);
              if ($from.node(d).canReplaceWith(idx, blank && d === $from.depth - 1 ? idx + 1 : idx, type)) {
                at = blank && d === $from.depth - 1 ? $from.before(d + 1) : $from.after(d + 1);
                depthHere = sectionsAbove($from, d);
                break;
              }
            }
            if (at < 0) return false;
            if (depthHere + 1 > max) {
              opts.notify(limitMessage(max));
              return false;
            }
            if (!dispatch) return true;
            const node = type.create({ title: '' }, state.schema.nodes.paragraph.create());
            if (blank) tr.replaceWith($from.before(), $from.after(), node);
            else tr.insert(at, node);
            const start = blank ? $from.before() : at;
            tr.setSelection(TextSelection.near(tr.doc.resolve(start + 2)));
            tr.scrollIntoView();
            dispatch(tr);
            focusTitle(editor, start);
            return true;
          }

          // a selection: every block it touches goes into one new section
          const containers = new Set(['doc', 'section', 'callout', 'blockquote', 'listItem', 'taskItem']);
          const range: NodeRange | null = $from.blockRange($to, (n) => containers.has(n.type.name));
          if (!range) return false;
          const above = sectionsAbove($from, range.depth);
          let inner = 0;
          for (let i = range.startIndex; i < range.endIndex; i++) {
            const c = range.parent.child(i);
            inner = Math.max(inner, (isSection(c) ? 1 : 0) + sectionDepthBelow(c));
          }
          if (above + 1 + inner > max) {
            opts.notify(limitMessage(max));
            return false;
          }
          const wrapping = findWrapping(range, type, { title: '' });
          if (!wrapping) {
            opts.notify('That can’t be wrapped in a section. Try selecting whole paragraphs or pictures.');
            return false;
          }
          if (!dispatch) return true;
          tr.wrap(range, wrapping);
          dispatch(tr.scrollIntoView());
          return true;
        },
    };
  },

  addNodeView() {
    const editor = this.editor;
    const opts = this.options;
    return ({ node: first, getPos }) => {
      let node = first;
      const dom = document.createElement('div');
      dom.className = 'rt-section';
      dom.setAttribute('data-section', '');

      const head = document.createElement('div');
      head.className = 'rt-section-head';
      head.contentEditable = 'false';
      const arrow = document.createElement('button');
      arrow.type = 'button';
      arrow.className = 'rt-section-arrow';
      arrow.tabIndex = 0;
      arrow.textContent = '▾';
      const title = document.createElement('input');
      title.type = 'text';
      title.className = 'rt-section-title';
      title.maxLength = TITLE_MAX;
      title.placeholder = 'Section title';
      title.setAttribute('aria-label', 'Section title');
      title.spellcheck = false;
      const meta = document.createElement('span');
      meta.className = 'rt-section-meta';
      const ungroup = document.createElement('button');
      ungroup.type = 'button';
      ungroup.className = 'rt-section-ungroup';
      ungroup.textContent = 'Ungroup';
      ungroup.title = 'Remove the section box and keep everything inside it';
      ungroup.setAttribute('aria-label', 'Remove the section but keep what is inside');
      const act = (label: string, cls: string, aria: string, editOnly: boolean) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `rt-section-act ${cls}${editOnly ? ' edit-only' : ''}`;
        b.textContent = label;
        b.setAttribute('aria-label', aria);
        b.hidden = true;
        return b;
      };
      // buttons of a transcript section (made by the Transcribe button)
      const copy = act('Copy', 'rt-tr-copy', 'Copy the transcript', false);
      const ai = (mode: RewriteMode, label: string) => {
        const b = act(label, `rt-tr-ai rt-tr-ai-${mode}`, `${REWRITE_LABELS[mode]}: the transcript (you see a preview first)`, true);
        b.title = `${REWRITE_LABELS[mode]}: see a preview first, nothing changes until you choose`;
        b.addEventListener('click', () => {
          const p = pos();
          if (p >= 0 && editor.isEditable) opts.onRewrite(p, mode);
        });
        return b;
      };
      const tidy = ai('tidy', 'Tidy up');
      const sum = ai('summarize', 'Summarize');
      const bul = ai('bullets', 'Bullets');
      const again = act('', 'rt-tr-again', 'Transcribe the voice note again', true);
      again.innerHTML = '<span class="long">Transcribe again</span><span class="short">Again</span>';
      const removeTr = act('Remove', 'rt-tr-remove', 'Remove the transcript', true);
      head.append(arrow, title, meta, copy, tidy, sum, bul, again, removeTr, ungroup);
      const body = document.createElement('div');
      body.className = 'rt-section-body';
      dom.append(head, body);

      const pos = () => {
        const p = getPos();
        return typeof p === 'number' ? p : -1;
      };
      const isClosed = () => (sectionKey.getState(editor.state)?.closed ?? []).includes(pos());
      const paint = () => {
        const closed = isClosed();
        if (document.activeElement !== title) title.value = String(node.attrs.title ?? '');
        arrow.textContent = closed ? '▸' : '▾';
        arrow.setAttribute('aria-expanded', String(!closed));
        const label = closed ? 'Open this section' : 'Close this section';
        arrow.setAttribute('aria-label', label);
        arrow.title = label;
        const transcript = node.attrs.kind === 'transcript';
        dom.classList.toggle('is-transcript', transcript);
        for (const b of [copy, tidy, sum, bul, again, removeTr]) b.hidden = !transcript;
        ungroup.hidden = transcript;
        meta.textContent = transcript ? describeTranscript(node) : describeSection(node);
      };

      const toggle = () => {
        const p = pos();
        if (p < 0) return;
        toggleSection(editor, p);
      };
      // a click anywhere on the title row opens or closes it, except on the title box while editing
      head.addEventListener('mousedown', (e) => {
        const t = e.target as HTMLElement;
        if (t === title && editor.isEditable) return;
        if (t.closest('.rt-section-ungroup, .rt-section-act')) return;
        e.preventDefault(); // keeps the caret and focus where they are
      });
      head.addEventListener('click', (e) => {
        const t = e.target as HTMLElement;
        if (t.closest('.rt-section-ungroup, .rt-section-act')) return;
        if (t === title && editor.isEditable) return;
        toggle();
      });
      let copied = 0;
      copy.addEventListener('click', () => {
        const done = () => {
          copy.textContent = 'Copied';
          window.clearTimeout(copied);
          copied = window.setTimeout(() => (copy.textContent = 'Copy'), 1400);
        };
        try {
          void navigator.clipboard.writeText(transcriptText(node)).then(done, () => undefined);
        } catch {
          /* clipboard blocked: nothing to do */
        }
      });
      again.addEventListener('click', () => {
        const p = pos();
        if (p >= 0 && editor.isEditable) opts.onTranscribeAgain(p);
      });
      removeTr.addEventListener('click', () => {
        const p = pos();
        const n = p >= 0 ? editor.state.doc.nodeAt(p) : null;
        if (!isSection(n) || !editor.isEditable) return;
        if (!opts.confirm('Remove this transcript from the note? (Ctrl+Z brings it back.)')) return;
        editor.view.dispatch(editor.state.tr.delete(p, p + n.nodeSize).scrollIntoView());
        editor.view.focus();
      });
      ungroup.addEventListener('click', () => {
        const p = pos();
        if (p < 0 || !editor.isEditable) return;
        const n = editor.state.doc.nodeAt(p);
        if (!isSection(n)) return;
        const tr = editor.state.tr.replaceWith(p, p + n.nodeSize, n.content);
        editor.view.dispatch(tr.scrollIntoView());
        editor.view.focus();
      });
      const commitTitle = () => {
        if (!editor.isEditable) return;
        const p = pos();
        const n = p >= 0 ? editor.state.doc.nodeAt(p) : null;
        if (!isSection(n)) return;
        const next = cleanTitle(title.value);
        title.value = next;
        if (next === String(n.attrs.title ?? '')) return;
        editor.view.dispatch(editor.state.tr.setNodeMarkup(p, undefined, { ...n.attrs, title: next }));
      };
      title.addEventListener('focus', () => (title.readOnly = !editor.isEditable)); // Display mode can switch to Edit without a redraw
      title.addEventListener('change', commitTitle);
      title.addEventListener('blur', commitTitle);
      title.addEventListener('keydown', (e) => {
        e.stopPropagation(); // keys typed in the box are for the box
        if (e.key === 'Enter') {
          e.preventDefault();
          commitTitle();
          const p = pos();
          if (p >= 0) editor.chain().focus(p + 2).run();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          title.value = String(node.attrs.title ?? '');
          editor.view.focus();
        }
      });
      for (const ev of ['keyup', 'keypress', 'input', 'paste', 'cut', 'copy', 'beforeinput'] as const) title.addEventListener(ev, (e) => e.stopPropagation());

      paint();
      return {
        dom,
        contentDOM: body,
        update(n) {
          if (n.type !== node.type) return false;
          node = n;
          paint();
          return true;
        },
        stopEvent: (e) => head.contains(e.target as Element),
        ignoreMutation: (m) => !body.contains(m.target) && m.target !== body,
      };
    };
  },

  addProseMirrorPlugins() {
    const opts = this.options;
    return [
      new Plugin<SectionState>({
        key: sectionKey,
        state: {
          init: (_c, state) => {
            const closed = matchSigs(state.doc, opts.initial());
            return { closed, deco: build(state.doc, new Set(closed)) };
          },
          apply(tr, prev, _old, state) {
            let closed = prev.closed;
            let changed = false;
            if (tr.docChanged) {
              closed = closed.map((p) => tr.mapping.map(p));
              changed = true;
            }
            const meta = tr.getMeta(sectionKey) as SectionMeta | undefined;
            if (meta) {
              changed = true;
              if ('toggle' in meta) closed = closed.includes(meta.toggle) ? closed.filter((p) => p !== meta.toggle) : [...closed, meta.toggle];
              else if ('all' in meta) closed = meta.all ? allSections(tr.doc).map((s) => s.pos) : [];
              else closed = revealed(tr.doc, closed, meta.reveal);
            } else if (tr.selectionSet || tr.docChanged) {
              // the caret got into a closed section (typing, arrow keys, a click): open it
              const open = revealed(tr.doc, closed, state.selection.from, state.selection.to);
              if (open.length !== closed.length) {
                closed = open;
                changed = true;
              }
            }
            if (!changed) return prev;
            closed = validClosed(tr.doc, closed);
            return { closed, deco: build(tr.doc, new Set(closed)) };
          },
        },
        props: { decorations: (state) => sectionKey.getState(state)?.deco ?? DecorationSet.empty },
        // a section never ends in a picture or a table: there is always a line below it to click in and type
        appendTransaction: (_trs, _old, state) => {
          const missing = allSections(state.doc).filter((s) => s.node.lastChild?.type.name !== 'paragraph');
          if (missing.length === 0) return null;
          const tr = state.tr;
          const ends = missing.map((s) => s.pos + s.node.nodeSize - 1).sort((a, b) => b - a); // from the end, so earlier places do not move
          for (const at of ends) tr.insert(at, state.schema.nodes.paragraph.create());
          return tr.setMeta('addToHistory', false);
        },
        view: () => ({
          update: (view, prev) => {
            const a = sectionKey.getState(prev)?.closed ?? [];
            const b = sectionKey.getState(view.state)?.closed ?? [];
            if (a.length === b.length && a.every((p, i) => p === b[i]) && prev.doc === view.state.doc) return;
            if (a.length === 0 && b.length === 0) return;
            opts.onChange(sigsOf(view.state.doc, b));
          },
        }),
      }),
    ];
  },
});

/** Closes or opens one section; a caret that would end up hidden moves just after it. */
export function toggleSection(editor: Editor, pos: number) {
  const { state, view } = editor;
  const st = sectionKey.getState(state);
  const node = state.doc.nodeAt(pos);
  if (!st || !isSection(node)) return;
  const tr = state.tr.setMeta(sectionKey, { toggle: pos } satisfies SectionMeta).setMeta('addToHistory', false);
  if (!st.closed.includes(pos)) moveCaretOut(tr, pos, node);
  view.dispatch(tr);
}

function moveCaretOut(tr: import('@tiptap/pm/state').Transaction, pos: number, node: PMNode) {
  const end = pos + node.nodeSize;
  const { from, to } = tr.selection;
  const inside = (p: number) => p > pos && p < end;
  if (!inside(from) && !inside(to)) return;
  const after = Selection.findFrom(tr.doc.resolve(end), 1, true);
  const before = Selection.findFrom(tr.doc.resolve(pos), -1, true);
  const pick = [after, before].find((s) => s && !inside(s.from));
  if (pick) tr.setSelection(pick);
}

/** Closes (true) or opens (false) every section at once. */
export function foldSections(editor: Editor, on: boolean) {
  const { state, view } = editor;
  const tr = state.tr.setMeta(sectionKey, { all: on } satisfies SectionMeta).setMeta('addToHistory', false);
  if (on) {
    // keep the caret out of the hidden parts: put it after the outermost section it is in
    const { from } = tr.selection;
    const top = allSections(tr.doc).find((s) => from > s.pos && from < s.pos + s.node.nodeSize);
    if (top) moveCaretOut(tr, top.pos, top.node);
  }
  view.dispatch(tr);
}

/** Opens whatever section hides `pos` (used before Find, the table of contents or a bookmark link scrolls there). */
export function revealSectionAt(editor: Editor, pos: number) {
  const st = sectionKey.getState(editor.state);
  if (!st || st.closed.length === 0) return;
  editor.view.dispatch(editor.state.tr.setMeta(sectionKey, { reveal: pos } satisfies SectionMeta).setMeta('addToHistory', false));
}

/** The closed sections as {n-th section, title}, for remembering. */
export function sectionSigs(editor: Editor): FoldSig[] {
  return sigsOf(editor.state.doc, sectionKey.getState(editor.state)?.closed ?? []);
}

export const sectionCount = (editor: Editor) => allSections(editor.state.doc).length;
export const hasClosedSections = (editor: Editor) => (sectionKey.getState(editor.state)?.closed.length ?? 0) > 0;
export { focusTitle as focusSectionTitle };
