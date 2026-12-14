/**
 * Code blocks with a title row: an optional name (for example the program name), the language as a typed tag, the number of
 * lines and a Copy button; the arrow folds the code down to that one row. In note.md the name follows the language on the
 * opening fence (```abap ZMM_STOCK_REPORT), so older notes and other Markdown readers keep working.
 *
 * Open or closed is for looking only, like folded headings and sections: nothing in the note changes (no text, no Markdown, no
 * "unsaved"); closed ones are remembered on this device by their number and name. A block opens by itself when the caret gets
 * into it, or when Find, the table of contents or a bookmark link goes to something inside it.
 */
import type { Editor } from '@tiptap/core';
import CodeBlock, { type CodeBlockOptions } from '@tiptap/extension-code-block';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { codeColorsPlugin } from './code-colors';
import type { FoldSig } from './heading-fold';

const NAME_MAX = 80;
const LANG_MAX = 20;

/** The types that get colours (value saved in the note, label shown). Anything else is "Others": no colours. */
export const CODE_TYPES: { value: string; label: string }[] = [
  { value: 'abap', label: 'ABAP' },
  { value: 'sql', label: 'SQL' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'json', label: 'JSON' },
  { value: 'python', label: 'Python' },
  { value: 'bash', label: 'Bash / Shell' },
  { value: 'css', label: 'CSS' },
  { value: 'html', label: 'HTML / XML' },
];
/** Older spellings in existing notes (```js) that still show as the matching entry. */
const TYPE_ALIASES: Record<string, string> = { js: 'javascript', jsx: 'javascript', ts: 'typescript', py: 'python', sh: 'bash', shell: 'bash', xml: 'html', svg: 'html', markup: 'html' };
const option = (label: string, value: string) => {
  const o = document.createElement('option');
  o.textContent = label;
  o.value = value;
  return o;
};
export const canonicalType = (t: string) => (TYPE_ALIASES[t.toLowerCase()] ?? t.toLowerCase());

interface CodeState {
  /** Start positions of the closed code blocks. */
  closed: number[];
  deco: DecorationSet;
}
type CodeMeta = { toggle: number } | { all: boolean } | { reveal: number };

export const codeFoldKey = new PluginKey<CodeState>('codeFold');

const isCode = (n: PMNode | null | undefined): n is PMNode => !!n && n.type.name === 'codeBlock';
export const cleanCodeName = (t: string) => t.replace(/[`\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
export const cleanCodeLang = (t: string) => t.replace(/[^\w+-]/g, '').slice(0, LANG_MAX);

function allCodes(doc: PMNode): { pos: number; node: PMNode }[] {
  const out: { pos: number; node: PMNode }[] = [];
  doc.descendants((node, pos) => {
    if (isCode(node)) out.push({ pos, node });
    return !isCode(node);
  });
  return out;
}

/** "12 lines", "1 line" or "empty". */
export function describeCode(node: PMNode): string {
  const text = node.textContent;
  if (!text) return 'empty';
  const n = text.split('\n').length;
  return `${n} ${n === 1 ? 'line' : 'lines'}`;
}

function build(doc: PMNode, closed: ReadonlySet<number>): DecorationSet {
  const decos: Decoration[] = [];
  for (const s of allCodes(doc)) if (closed.has(s.pos)) decos.push(Decoration.node(s.pos, s.pos + s.node.nodeSize, { class: 'is-closed' }));
  return DecorationSet.create(doc, decos);
}

const validClosed = (doc: PMNode, list: number[]): number[] => {
  const set = new Set<number>();
  for (const p of list) {
    const n = p >= 0 && p < doc.content.size ? doc.nodeAt(p) : null;
    if (isCode(n)) set.add(p);
  }
  return [...set].sort((a, b) => a - b);
};

/** Opens every closed block that has `from` or `to` inside it. */
function revealed(doc: PMNode, closed: number[], from: number, to = from): number[] {
  return closed.filter((p) => {
    const n = doc.nodeAt(p);
    if (!n) return false;
    const end = p + n.nodeSize;
    return !((from > p && from < end) || (to > p && to < end));
  });
}

const sigName = (n: PMNode) => (String(n.attrs.name ?? '') || String(n.attrs.language ?? '')).slice(0, 120);

function sigsOf(doc: PMNode, closed: number[]): FoldSig[] {
  const out: FoldSig[] = [];
  allCodes(doc).forEach((s, i) => {
    if (closed.includes(s.pos)) out.push({ i, t: sigName(s.node) });
  });
  return out;
}

function matchSigs(doc: PMNode, sigs: FoldSig[]): number[] {
  if (sigs.length === 0) return [];
  const all = allCodes(doc);
  const out: number[] = [];
  for (const s of sigs) {
    const h = all[s.i];
    if (h && sigName(h.node) === s.t) out.push(h.pos);
  }
  return out;
}

export interface CodeFoldOptions {
  /** Closed code blocks remembered for this note (applied when the editor is created). */
  initial: () => FoldSig[];
  /** The closed code blocks changed (view only: never an edit). */
  onChange: (closed: FoldSig[]) => void;
}

export const CodeBlockFold = CodeBlock.extend<CodeBlockOptions & CodeFoldOptions>({
  addOptions() {
    return { ...(this.parent?.() as CodeBlockOptions), initial: () => [], onChange: () => undefined };
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      name: {
        default: '',
        parseHTML: (el: HTMLElement) => cleanCodeName(el.getAttribute('data-code-name') ?? ''),
      },
    };
  },

  /** The plain version (copy, print): the name goes above the code by a style. */
  renderHTML({ node, HTMLAttributes }) {
    const name = String(node.attrs.name ?? '');
    const lang = String(node.attrs.language ?? '');
    return [
      'pre',
      { ...(name ? { 'data-code-name': name } : {}) },
      ['code', { ...HTMLAttributes, class: lang ? `${this.options.languageClassPrefix}${lang}` : null }, 0],
    ];
  },

  addNodeView() {
    const editor = this.editor;
    return ({ node: first, getPos }) => {
      let node = first;
      const dom = document.createElement('div');
      dom.className = 'rt-code';

      const head = document.createElement('div');
      head.className = 'rt-code-head';
      head.contentEditable = 'false';
      const arrow = document.createElement('button');
      arrow.type = 'button';
      arrow.className = 'rt-code-arrow';
      arrow.textContent = '▾';
      const name = document.createElement('input');
      name.type = 'text';
      name.className = 'rt-code-name';
      name.maxLength = NAME_MAX;
      name.placeholder = 'Name (optional)';
      name.setAttribute('aria-label', 'Code name');
      name.spellcheck = false;
      const lang = document.createElement('select');
      lang.className = 'rt-code-lang';
      lang.setAttribute('aria-label', 'Code type (decides the colours)');
      lang.title = 'Code type: decides the colours. Others = no colours.';
      const optOthers = option('Others', '');
      lang.append(optOthers, ...CODE_TYPES.map((t) => option(t.label, t.value)));
      let optOwn: HTMLOptionElement | null = null;
      const meta = document.createElement('span');
      meta.className = 'rt-code-meta';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'rt-code-copy';
      copy.textContent = 'Copy';
      copy.setAttribute('aria-label', 'Copy the code');
      head.append(arrow, name, lang, meta, copy);

      const pre = document.createElement('pre');
      const code = document.createElement('code');
      pre.append(code);
      dom.append(head, pre);

      const pos = () => {
        const p = getPos();
        return typeof p === 'number' ? p : -1;
      };
      const isClosed = () => (codeFoldKey.getState(editor.state)?.closed ?? []).includes(pos());
      const paint = () => {
        const closed = isClosed();
        if (document.activeElement !== name) name.value = String(node.attrs.name ?? '');
        // a type from an older note that is not in the list (```c++) stays as its own entry so nothing is lost
        const typed = String(node.attrs.language ?? '');
        const shown = canonicalType(typed);
        optOwn?.remove();
        optOwn = null;
        if (typed && !CODE_TYPES.some((t) => t.value === shown)) {
          optOwn = option(typed, typed);
          lang.append(optOwn);
          lang.value = typed;
        } else lang.value = typed ? shown : '';
        lang.style.width = `calc(${(lang.selectedOptions[0]?.textContent ?? 'Others').length}ch + 2.6rem)`; // as wide as the chosen type, not the longest one
        arrow.textContent = closed ? '▸' : '▾';
        arrow.setAttribute('aria-expanded', String(!closed));
        const label = closed ? 'Open this code' : 'Close this code';
        arrow.setAttribute('aria-label', label);
        arrow.title = label;
        meta.textContent = describeCode(node);
        dom.classList.toggle('has-name', !!node.attrs.name);
        dom.classList.toggle('has-lang', !!node.attrs.language);
      };

      const toggle = () => {
        const p = pos();
        if (p >= 0) toggleCode(editor, p);
      };
      const inBox = (t: EventTarget | null) => t === name || t === lang || (t instanceof Element && t.closest('.rt-code-lang') === lang);
      head.addEventListener('mousedown', (e) => {
        if (inBox(e.target) && editor.isEditable) return;
        e.preventDefault(); // keeps the caret and focus where they are
      });
      head.addEventListener('click', (e) => {
        const t = e.target as HTMLElement;
        if (t.closest('.rt-code-copy')) return;
        if (inBox(t) && editor.isEditable) return;
        toggle();
      });
      let timer = 0;
      copy.addEventListener('click', () => {
        const text = node.textContent;
        const done = () => {
          copy.textContent = 'Copied';
          window.clearTimeout(timer);
          timer = window.setTimeout(() => (copy.textContent = 'Copy'), 1400);
        };
        try {
          void navigator.clipboard.writeText(text).then(done, () => undefined);
        } catch {
          /* clipboard blocked: nothing to do */
        }
      });

      const commit = (attr: 'name' | 'language') => {
        if (!editor.isEditable) return;
        const p = pos();
        const n = p >= 0 ? editor.state.doc.nodeAt(p) : null;
        if (!isCode(n)) return;
        const next = attr === 'name' ? cleanCodeName(name.value) : cleanCodeLang(lang.value);
        if (attr === 'name') name.value = next;
        const prev = String(n.attrs[attr] ?? '');
        if (next === prev || (attr === 'language' && !next && !n.attrs.language)) return;
        if (attr === 'language' && canonicalType(prev) === next) return; // ```js already shows as JavaScript: nothing to change
        editor.view.dispatch(editor.state.tr.setNodeMarkup(p, undefined, { ...n.attrs, [attr]: attr === 'language' ? next || null : next }));
      };
      lang.addEventListener('change', () => {
        if (readOnlyNow()) return paint();
        commit('language');
        editor.view.focus();
      });
      // Display mode can switch to Edit without this row being redrawn, so editing is checked at the moment of use
      const readOnlyNow = () => !editor.isEditable;
      name.addEventListener('focus', () => (name.readOnly = readOnlyNow()));
      lang.addEventListener('mousedown', (e) => {
        if (readOnlyNow()) e.preventDefault();
      });
      lang.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (readOnlyNow() && e.key !== 'Tab') e.preventDefault();
      });
      for (const [box, attr] of [[name, 'name']] as const) {
        box.addEventListener('change', () => commit(attr));
        box.addEventListener('blur', () => commit(attr));
        box.addEventListener('keydown', (e) => {
          e.stopPropagation(); // keys typed in the box are for the box
          if (e.key === 'Enter') {
            e.preventDefault();
            commit(attr);
            const p = pos();
            if (p >= 0) editor.chain().focus(p + 1).run();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            box.value = String(node.attrs[attr] ?? '');
            editor.view.focus();
          }
        });
        for (const ev of ['keyup', 'keypress', 'input', 'paste', 'cut', 'copy', 'beforeinput'] as const) box.addEventListener(ev, (e) => e.stopPropagation());
      }

      paint();
      return {
        dom,
        contentDOM: code,
        update(n) {
          if (n.type !== node.type) return false;
          node = n;
          paint();
          return true;
        },
        stopEvent: (e) => head.contains(e.target as Element),
        ignoreMutation: (m) => !code.contains(m.target) && m.target !== code,
      };
    };
  },

  addProseMirrorPlugins() {
    const opts = this.options;
    return [
      ...(this.parent?.() ?? []),
      codeColorsPlugin(),
      new Plugin<CodeState>({
        key: codeFoldKey,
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
            const meta = tr.getMeta(codeFoldKey) as CodeMeta | undefined;
            if (meta) {
              changed = true;
              if ('toggle' in meta) closed = closed.includes(meta.toggle) ? closed.filter((p) => p !== meta.toggle) : [...closed, meta.toggle];
              else if ('all' in meta) closed = meta.all ? allCodes(tr.doc).map((s) => s.pos) : [];
              else closed = revealed(tr.doc, closed, meta.reveal);
            } else if (tr.selectionSet || tr.docChanged) {
              // the caret got into a closed block (typing, arrow keys, a click): open it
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
        props: { decorations: (state) => codeFoldKey.getState(state)?.deco ?? DecorationSet.empty },
        view: () => ({
          update: (view, prev) => {
            const a = codeFoldKey.getState(prev)?.closed ?? [];
            const b = codeFoldKey.getState(view.state)?.closed ?? [];
            if (a.length === b.length && a.every((p, i) => p === b[i]) && prev.doc === view.state.doc) return;
            if (a.length === 0 && b.length === 0) return;
            opts.onChange(sigsOf(view.state.doc, b));
          },
        }),
      }),
    ];
  },
});

/** Closes or opens one code block; a caret that would end up hidden moves just after it. */
export function toggleCode(editor: Editor, pos: number) {
  const { state, view } = editor;
  const st = codeFoldKey.getState(state);
  const node = state.doc.nodeAt(pos);
  if (!st || !isCode(node)) return;
  const tr = state.tr.setMeta(codeFoldKey, { toggle: pos } satisfies CodeMeta).setMeta('addToHistory', false);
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

/** Closes (true) or opens (false) every code block at once. */
export function foldCodes(editor: Editor, on: boolean) {
  const { state, view } = editor;
  const tr = state.tr.setMeta(codeFoldKey, { all: on } satisfies CodeMeta).setMeta('addToHistory', false);
  if (on) {
    const { from } = tr.selection;
    const hit = allCodes(tr.doc).find((s) => from > s.pos && from < s.pos + s.node.nodeSize);
    if (hit) moveCaretOut(tr, hit.pos, hit.node);
  }
  view.dispatch(tr);
}

/** Opens the code block that hides `pos` (used before Find, the table of contents or a bookmark link scrolls there). */
export function revealCodeAt(editor: Editor, pos: number) {
  const st = codeFoldKey.getState(editor.state);
  if (!st || st.closed.length === 0) return;
  editor.view.dispatch(editor.state.tr.setMeta(codeFoldKey, { reveal: pos } satisfies CodeMeta).setMeta('addToHistory', false));
}

export const codeSigs = (editor: Editor): FoldSig[] => sigsOf(editor.state.doc, codeFoldKey.getState(editor.state)?.closed ?? []);
