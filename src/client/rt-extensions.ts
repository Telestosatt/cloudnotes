import { revealPos } from './heading-fold';
import { hideCaptionBar, showCaptionBar, type CapBarAction, type CapBarState } from './caption-bar';
import type { Editor } from '@tiptap/core';
import { Extension, InputRule, Mark, Node, mergeAttributes, nodePasteRule, wrappingInputRule } from '@tiptap/core';
import Code from '@tiptap/extension-code';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import { ensureFontSize, ensureLineHeight } from './line-height';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { FONT_STACKS, cleanFontSize, cleanCapStyle, cleanLh, cleanPictureStretch, cleanPictureWidth, formatCapStyle, parseCapStyle, PARA_ALIGNS, type CapStyle, type FontKey, type ParaAlign } from './markdown';
import { NOTE_ID_PATTERN, isInternalHref, parseInternalHref } from '../shared/links';
import { BOOKMARK_ID_PATTERN } from '../shared/bookmarks';
import { termRanges } from '../shared/search';
import { planMediaNames, type MediaEntry } from '../shared/media';
import { fixUnknownDuration } from './media-speed';
import { upgradePlayer } from './plyr-player';
import { attachHoverPreview, copyFailReason, copyPicture, downloadFile, openAttachMenu, openInTab, openLightbox, openMediaPlayer, whenVisible, type PictureRef } from './picture-view';

/**
 * Custom pieces of the visual editor. They map one-to-one onto what richtext.ts reads and writes
 * (note.md Markdown): font spans, callouts, >>> note links, links and table alignment.
 */

// ---------------------------------------------------------------------------
// Font family and size (stored as `<span style="font-family:…;font-size:…px">` in note.md)
// ---------------------------------------------------------------------------
declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    fontStyle: {
      /** Sets the font family and/or size of the selection (null clears that part). */
      setFontStyle: (change: { fontFamily?: FontKey | null; fontSize?: number | null }) => ReturnType;
    };
    callout: {
      setCallout: (kind: string) => ReturnType;
      toggleCallout: (kind: string) => ReturnType;
      unsetCallout: () => ReturnType;
    };
    noteLink: {
      insertNoteLink: (id: string) => ReturnType;
    };
    bookmark: {
      insertBookmark: (id: string, label: string) => ReturnType;
    };
    link: {
      /** Inserts `text` at the caret (replacing the selection, if any) as a hyperlink to `href`. */
      insertLink: (text: string, href: string) => ReturnType;
    };
    paraFormat: {
      /** Aligns and/or spaces the paragraphs and headings of the selection (null clears that part). */
      setParaFormat: (change: { textAlign?: ParaAlign | null; lineHeight?: number | null }) => ReturnType;
    };
  }
}

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, '');

export const FontStyle = Extension.create({
  name: 'fontStyle',

  addGlobalAttributes() {
    return [
      {
        types: ['textStyle'],
        attributes: {
          fontFamily: {
            default: null,
            parseHTML: (el: HTMLElement) => {
              const k = el.getAttribute('data-ff');
              if (k && k in FONT_STACKS) return k;
              const raw = el.style.fontFamily;
              if (!raw) return null;
              const key = (Object.keys(FONT_STACKS) as FontKey[]).find((k) => squash(FONT_STACKS[k]) === squash(raw));
              return key ?? null;
            },
            renderHTML: (attrs: Record<string, unknown>) => {
              const key = attrs.fontFamily as FontKey | null;
              // data attributes + CSS rules: inline style attributes are blocked by the page's security policy
              return key && key in FONT_STACKS ? { 'data-ff': key } : {};
            },
          },
          fontSize: {
            default: null,
            parseHTML: (el: HTMLElement) => {
              const m = /^(\d{1,3})px$/.exec(el.style.fontSize);
              return cleanFontSize(el.getAttribute('data-fs') || (m ? m[1] : null));
            },
            renderHTML: (attrs: Record<string, unknown>) => {
              const n = attrs.fontSize as number | null;
              if (n) ensureFontSize(n);
              return n ? { 'data-fs': String(n) } : {};
            },
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setFontStyle:
        (change) =>
        ({ state, tr, dispatch }) => {
          const type = state.schema.marks.textStyle;
          if (!type) return false;
          const merge = (cur: Record<string, unknown> | undefined) => {
            const next = {
              fontFamily: (cur?.fontFamily as FontKey | null | undefined) ?? null,
              fontSize: (cur?.fontSize as number | null | undefined) ?? null,
            };
            if ('fontFamily' in change) next.fontFamily = change.fontFamily ?? null;
            if ('fontSize' in change) next.fontSize = change.fontSize ?? null;
            return next;
          };
          if (!dispatch) return true;
          const { from, to, empty, $from } = state.selection;
          if (empty) {
            const marks = state.storedMarks ?? $from.marks();
            const prev = marks.find((m) => m.type === type);
            const next = merge(prev?.attrs);
            const kept = marks.filter((m) => m.type !== type);
            tr.setStoredMarks(next.fontFamily || next.fontSize ? [...kept, type.create(next)] : kept);
            return true;
          }
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (!node.isInline) return;
            const a = Math.max(from, pos);
            const b = Math.min(to, pos + node.nodeSize);
            const next = merge(type.isInSet(node.marks)?.attrs);
            tr.removeMark(a, b, type);
            if (next.fontFamily || next.fontSize) tr.addMark(a, b, type.create(next));
          });
          return true;
        },
    };
  },
});

// ---------------------------------------------------------------------------
// Inline code that can still be bold, italic, a link …
// ---------------------------------------------------------------------------
export const CodeMark = Code.extend({ excludes: '' });

// ---------------------------------------------------------------------------
// Links ([text](https://…) in note.md)
// ---------------------------------------------------------------------------
const SAFE_HREF = /^(https?:\/\/|mailto:)[^\s<>"]*$/i;
export const isSafeHref = (href: string) => SAFE_HREF.test(href) || isInternalHref(href);

export const LinkMark = Mark.create({
  name: 'link',
  priority: 1000,
  inclusive: false,

  addAttributes() {
    return { href: { default: null } };
  },

  parseHTML() {
    return [
      {
        tag: 'a[href]',
        getAttrs: (el) => {
          const href = (el as HTMLElement).getAttribute('href') ?? '';
          return isSafeHref(href) ? { href } : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const target = parseInternalHref(String(HTMLAttributes.href ?? ''));
    const inside = target !== null;
    return [
      'a',
      mergeAttributes(
        inside ? { class: 'rt-link rt-link-note', ...(target.note ? { 'data-cn-card': `p:${target.note}` } : {}) } : { rel: 'noopener noreferrer nofollow', target: '_blank', class: 'rt-link' },
        HTMLAttributes,
      ),
      0,
    ];
  },

  addInputRules() {
    // Typing [text](https://example.com) turns into a link, like in a Markdown editor.
    const type = this.type;
    return [
      new InputRule({
        find: /\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s()<>"]+)\)$/,
        handler: ({ state, range, match }) => {
          state.tr.replaceWith(range.from, range.to, state.schema.text(match[1], [type.create({ href: match[2] })]));
        },
      }),
    ];
  },

  addCommands() {
    const type = this.type;
    return {
      // Replaces the selection (or inserts at the caret) with the given text, carrying the link mark.
      insertLink:
        (text: string, href: string) =>
        ({ chain }) =>
          chain()
            .insertContent({ type: 'text', text, marks: [{ type: type.name, attrs: { href } }] })
            .run(),
    };
  },
});

// ---------------------------------------------------------------------------
// Callout boxes ("> [!NOTE] Title" in note.md)
// ---------------------------------------------------------------------------
export const CALLOUT_LABELS: Record<string, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  danger: 'Danger',
};

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,

  addAttributes() {
    return {
      kind: {
        default: 'note',
        parseHTML: (el: HTMLElement) => {
          const k = el.getAttribute('data-callout') ?? 'note';
          return k in CALLOUT_LABELS ? k : 'note';
        },
      },
      title: {
        default: '',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-callout-title') ?? '',
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-callout]' }];
  },

  renderHTML({ node }) {
    const kind = String(node.attrs.kind);
    const title = String(node.attrs.title ?? '');
    return [
      'div',
      {
        class: `rt-callout rt-callout-${kind in CALLOUT_LABELS ? kind : 'note'}`,
        'data-callout': kind,
        'data-callout-title': title,
        'data-label': title || CALLOUT_LABELS[kind] || 'Note',
      },
      0,
    ];
  },

  addCommands() {
    return {
      setCallout:
        (kind) =>
        ({ commands }) =>
          commands.wrapIn(this.name, { kind }),
      toggleCallout:
        (kind) =>
        ({ commands }) =>
          commands.toggleWrap(this.name, { kind }),
      unsetCallout:
        () =>
        ({ commands }) =>
          commands.lift(this.name),
    };
  },

  addInputRules() {
    // Typing [!NOTE] and a space at the start of a line makes a callout.
    return [
      wrappingInputRule({
        find: /^\[!(note|tip|important|warning|danger)\]\s$/i,
        type: this.type,
        getAttributes: (match) => ({ kind: match[1].toLowerCase() }),
      }),
    ];
  },
});

// ---------------------------------------------------------------------------
// >>>NT-1001 note links, shown as a chip
// ---------------------------------------------------------------------------
export interface NoteLinkOptions {
  /** Title of the note with this ID, or null when it is not known (yet). */
  resolve: (id: string) => string | null;
  /** Opens the note. */
  onOpen: (id: string) => void;
  /** True while the note can be edited (then Ctrl/Cmd+click opens a link; otherwise a plain click does). */
  isEditable: () => boolean;
  /** True once the list of all notes is complete, so an unknown ID really means a missing note. */
  indexReady: () => boolean;
}

export const NoteLink = Node.create<NoteLinkOptions, { chips: Set<() => void>; refresh: () => void }>({
  name: 'noteLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return { resolve: () => null, onOpen: () => undefined, isEditable: () => true, indexReady: () => false };
  },

  addStorage() {
    const chips = new Set<() => void>();
    return { chips, refresh: () => chips.forEach((f) => f()) };
  },

  addAttributes() {
    return {
      id: {
        default: '',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-note-id') ?? '',
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-note-id]',
        getAttrs: (el) => {
          const id = (el as HTMLElement).getAttribute('data-note-id') ?? '';
          return new RegExp(`^${NOTE_ID_PATTERN}$`).test(id) ? { id } : false;
        },
      },
    ];
  },

  renderHTML({ node }) {
    return ['span', { class: 'note-chip', 'data-note-id': String(node.attrs.id) }, `>>>${node.attrs.id}`];
  },

  renderText({ node }) {
    return `>>>${node.attrs.id}`;
  },

  addNodeView() {
    const opts = this.options;
    const chips = this.storage.chips;
    return ({ node: initial }) => {
      let id = String(initial.attrs.id);
      const dom = document.createElement('span');
      dom.className = 'note-chip';
      dom.contentEditable = 'false';
      const paint = () => {
        const title = opts.resolve(id);
        dom.setAttribute('data-note-id', id);
        const missing = !title && opts.indexReady();
        if (title) dom.setAttribute('data-cn-card', `p:${id}`);
        else dom.removeAttribute('data-cn-card');
        dom.classList.toggle('unresolved', !title);
        dom.classList.toggle('missing', missing);
        dom.textContent = title ?? (missing ? `⚠ ${id}` : `>>>${id}`);
        dom.title = title
          ? `${id} — ${title}${opts.isEditable() ? ' (Ctrl/Cmd+click to open)' : ''}`
          : missing
            ? `${id} was not found (deleted or in the Trash)`
            : `Note ${id}`;
      };
      paint();
      chips.add(paint);
      dom.addEventListener('click', (e) => {
        if (!opts.isEditable() || e.ctrlKey || e.metaKey) {
          e.preventDefault();
          e.stopPropagation();
          opts.onOpen(id);
        }
      });
      return {
        dom,
        update: (n) => {
          if (n.type.name !== 'noteLink') return false;
          id = String(n.attrs.id);
          paint();
          return true;
        },
        destroy: () => {
          chips.delete(paint);
        },
        ignoreMutation: () => true,
      };
    };
  },

  addInputRules() {
    // Typing >>>NT-1001 followed by a space turns it into a chip.
    const type = this.type;
    return [
      new InputRule({
        find: new RegExp(`(^|\\s)>>>(${NOTE_ID_PATTERN})\\s$`),
        handler: ({ state, range, match }) => {
          const lead = match[1].length;
          const node = type.create({ id: match[2] });
          state.tr.replaceWith(range.from + lead, range.to, [node, state.schema.text(' ')]);
        },
      }),
    ];
  },

  addPasteRules() {
    return [
      nodePasteRule({
        find: new RegExp(`(>>>${NOTE_ID_PATTERN})(?![A-Za-z0-9])`, 'g'),
        type: this.type,
        getAttributes: (match) => ({ id: String(match[1]).slice(3) }),
      }),
    ];
  },

  addCommands() {
    return {
      insertNoteLink:
        (id) =>
        ({ chain }) =>
          chain()
            .insertContent([{ type: this.name, attrs: { id } }, { type: 'text', text: ' ' }])
            .run(),
    };
  },
});

// ---------------------------------------------------------------------------
// Bookmarks: a zero-width point marker (never wraps text, so it never entangles with other marks on the
// same word). Stored as <a id="BM-xyz" data-bm-label="..."></a> — see shared/bookmarks.ts. Its ID is permanent
// and never shown as editable text; only the label can be changed, from the (not yet built) Bookmark Manager.
// Invisible once the note is locked (Display mode); a small marker while editing, so it isn't invisible there too.
// ---------------------------------------------------------------------------
export const Bookmark = Node.create({
  name: 'bookmark',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      id: {
        default: '',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-bookmark-id') ?? '',
      },
      label: {
        default: '',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-bookmark-label') ?? '',
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-bookmark-id]',
        getAttrs: (el) => {
          const id = (el as HTMLElement).getAttribute('data-bookmark-id') ?? '';
          if (!new RegExp(`^${BOOKMARK_ID_PATTERN}$`).test(id)) return false;
          return { id, label: (el as HTMLElement).getAttribute('data-bookmark-label') ?? '' };
        },
      },
    ];
  },

  renderHTML({ node }) {
    return ['span', { class: 'bookmark-marker', 'data-bookmark-id': String(node.attrs.id), 'data-bookmark-label': String(node.attrs.label) }];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('span');
      dom.className = 'bookmark-marker';
      dom.contentEditable = 'false';
      const paint = (n: typeof node) => {
        const id = String(n.attrs.id);
        const label = String(n.attrs.label);
        dom.setAttribute('data-bookmark-id', id);
        dom.setAttribute('data-bookmark-label', label);
        dom.title = label ? `Bookmark: ${label} (${id})` : `Bookmark ${id}`;
      };
      paint(node);
      return {
        dom,
        update: (n) => {
          if (n.type.name !== 'bookmark') return false;
          paint(n);
          return true;
        },
        ignoreMutation: () => true,
      };
    };
  },

  addCommands() {
    return {
      insertBookmark:
        (id, label) =>
        ({ chain }) =>
          chain()
            .insertContent([{ type: this.name, attrs: { id, label } }, { type: 'text', text: ' ' }])
            .run(),
    };
  },
});

// ---------------------------------------------------------------------------
// Tables: one paragraph per cell (a Markdown table cell is a single line) and column alignment
// ---------------------------------------------------------------------------
const alignAttr = {
  align: {
    default: null,
    parseHTML: (el: HTMLElement) => {
      const a = el.getAttribute('data-align') || el.style.textAlign;
      return a === 'left' || a === 'center' || a === 'right' ? a : null;
    },
    renderHTML: (attrs: Record<string, unknown>) => (attrs.align ? { 'data-align': String(attrs.align) } : {}),
  },
};

export const RtTableCell = TableCell.extend({
  content: 'paragraph',
  addAttributes() {
    return { ...this.parent?.(), ...alignAttr };
  },
});

export const RtTableHeader = TableHeader.extend({
  content: 'paragraph',
  addAttributes() {
    return { ...this.parent?.(), ...alignAttr };
  },
});

/** A table cell holds one line, so Shift+Enter (line break) does nothing inside a table. */
export const TableCellGuard = Extension.create({
  name: 'tableCellGuard',
  priority: 1000,
  addKeyboardShortcuts() {
    const inCell = () => this.editor.isActive('tableCell') || this.editor.isActive('tableHeader');
    return {
      'Shift-Enter': () => inCell(),
      'Mod-Enter': () => inCell(),
    };
  },
});

// ---------------------------------------------------------------------------
// Placeholder text shown while the note is empty
// ---------------------------------------------------------------------------
/**
 * Keeps an empty paragraph at the very end of the note whenever the last block is a table, callout, list,
 * or a paragraph ending in a note-link chip. Without it there is no place to click or type below such content.
 * The extra line is invisible in the saved Markdown (trailing blank lines are trimmed).
 */
export const TrailingParagraph = Extension.create({
  name: 'trailingParagraph',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('trailingParagraph'),
        appendTransaction: (_trs, _old, state) => {
          const { doc, schema, tr } = state;
          const last = doc.lastChild;
          if (!last) return null;
          const needs = last.type.name !== 'paragraph' || (last.childCount > 0 && last.lastChild?.type.name === 'noteLink');
          if (!needs) return null;
          return tr.insert(doc.content.size, schema.nodes.paragraph.create()).setMeta('addToHistory', false);
        },
      }),
    ];
  },
});

export const EmptyPlaceholder = Extension.create<{ text: string }>({
  name: 'emptyPlaceholder',
  addOptions() {
    return { text: '' };
  },
  addProseMirrorPlugins() {
    const text = this.options.text;
    return [
      new Plugin({
        props: {
          decorations: ({ doc }) => {
            const first = doc.firstChild;
            if (doc.childCount === 1 && first && first.type.name === 'paragraph' && first.content.size === 0) {
              return DecorationSet.create(doc, [Decoration.node(0, first.nodeSize, { class: 'rt-empty', 'data-placeholder': text })]);
            }
            return null;
          },
        },
      }),
    ];
  },
});

/** The file name a new attachment will get when it is uploaded (decided by its caption), or null when its name is fixed. */
function plannedName(editor: Editor, isRenamable: (file: string) => boolean, file: string): string | null {
  if (!isRenamable(file)) return null;
  const entries: MediaEntry[] = [];
  editor.state.doc.descendants((n) => {
    if (n.type.name === 'audioClip' || n.type.name === 'mediaFile' || n.type.name === 'pictureFile') {
      entries.push({ file: String(n.attrs.file), caption: String(n.attrs.caption), rename: isRenamable(String(n.attrs.file)) });
    }
  });
  return planMediaNames(entries).get(file) ?? null;
}

// ===========================================================================
// Voice recordings: an audio player with an editable caption
// ===========================================================================
export interface AudioClipOptions {
  /** Where to play a file from (the browser's copy while it is new, else the cloud storage through the Worker). */
  src: (file: string) => string;
  /** True while the file has not been uploaded yet (it goes up with the next Save). */
  isPending: (file: string) => boolean;
  /** True while a Save is uploading the file: it cannot be removed from the note until that Save ends. */
  isHeld: (file: string) => boolean;
  /** True for a new file whose name is still decided by its caption. */
  isRenamable: (file: string) => boolean;
  isEditable: () => boolean;
  /** Asked before a recording is removed from the note; false cancels. */
  confirmRemove: (file: string, caption: string) => boolean;
  /** Called whenever the "not uploaded yet" state of any file may have changed. */
  subscribe: (fn: () => void) => () => void;
  /** Address that makes the browser download the file under its own name. */
  downloadSrc: (file: string) => string;
  /** Size in bytes, or null when it cannot be learned. */
  size: (file: string) => Promise<number | null>;
  fmtBytes: (n: number) => string;
  /** The Transcribe button of a voice note (its state, and what its buttons do). */
  transcribe: AudioTranscribeHooks;
}

/** What a voice note shows about its transcription. */
export interface TranscribeView {
  status: 'idle' | 'running' | 'ready' | 'error';
  /** One line for the status row: "Transcribing… part 2 of 5", "Transcript ready", the error … */
  text: string;
  /** 0–100 while running */
  percent: number;
}
export interface AudioTranscribeHooks {
  /** null = the button is not offered (e.g. a note that is not open for editing, or no way to read the file) */
  view: (file: string) => TranscribeView | null;
  /** Opens the language question. `seconds` is the recording's length when it is known (else 0). */
  open: (file: string, caption: string, seconds: number) => void;
  cancel: (file: string) => void;
  /** Puts a finished transcript into the note (switches to Edit mode if needed). */
  addReady: (file: string) => void;
  /** Throws the finished text or the error away. */
  dismiss: (file: string) => void;
  /** The voice notes of the open note that are being transcribed now. */
  running: () => string[];
  subscribe: (fn: () => void) => () => void;
}

const TR_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 9.5v5M6.5 6.5v11M10 9v6"/><path d="M14 8h7M14 12h7M14 16h5"/></svg>';

/** Video and audio files are not touched until they scroll into view; then only their metadata (length, first frame) is requested. */
function lazyMetadata(host: Element, media: HTMLMediaElement): () => void {
  return whenVisible(host, () => {
    if (media.preload !== 'none') return;
    media.preload = 'metadata';
    if (media.readyState === 0 && media.getAttribute('src')) media.load();
  });
}

export const AudioClip = Node.create<AudioClipOptions>({
  name: 'audioClip',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return {
      src: () => '',
      isPending: () => false,
      isHeld: () => false,
      isRenamable: () => false,
      isEditable: () => true,
      confirmRemove: () => true,
      subscribe: () => () => undefined,
      downloadSrc: () => '',
      size: async () => null,
      fmtBytes: (n) => String(n),
      transcribe: { view: () => null, open: () => undefined, cancel: () => undefined, addReady: () => undefined, dismiss: () => undefined, running: () => [], subscribe: () => () => undefined },
    };
  },

  addAttributes() {
    return {
      file: { default: '', parseHTML: (el: HTMLElement) => el.getAttribute('data-file') ?? '' },
      caption: { default: '', parseHTML: (el: HTMLElement) => el.getAttribute('data-caption') ?? '' },
    };
  },

  parseHTML() {
    return [{ tag: 'figure[data-audio-clip]' }];
  },

  renderHTML({ node }) {
    return ['figure', { 'data-audio-clip': '', 'data-file': String(node.attrs.file), 'data-caption': String(node.attrs.caption) }];
  },

  renderText({ node }) {
    return `[recording: ${node.attrs.caption || node.attrs.file}]`;
  },

  addNodeView() {
    const opts = this.options;
    return ({ node: initial, editor, getPos }) => {
      let file = String(initial.attrs.file);
      let caption = String(initial.attrs.caption);

      const dom = document.createElement('figure');
      dom.className = 'rt-audio';
      dom.contentEditable = 'false';
      dom.setAttribute('data-audio-clip', '');

      const bar = document.createElement('div');
      bar.className = 'rt-audio-bar';
      const icon = document.createElement('span');
      icon.className = 'rt-audio-icon';
      icon.textContent = '🎤';
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'none'; // the length is fetched only when the recording scrolls into view
      const badge = document.createElement('span');
      badge.className = 'rt-audio-badge';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'rt-audio-remove';
      remove.textContent = '✕';
      remove.title = 'Remove this recording from the note';
      const removeTitle = remove.title;
      remove.setAttribute('aria-label', 'Remove recording');
      fixUnknownDuration(audio);
      const menuBtn = document.createElement('button');
      menuBtn.type = 'button';
      menuBtn.className = 'rt-chip-menu';
      menuBtn.textContent = '⋯';
      menuBtn.title = 'Details, open or download';
      menuBtn.setAttribute('aria-label', 'Recording actions');
      menuBtn.setAttribute('aria-haspopup', 'menu');
      bar.append(icon, audio, menuBtn, badge, remove);
      lazyMetadata(dom, audio);

      const cap = document.createElement('div');
      cap.className = 'rt-audio-caption';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'rt-audio-input';
      input.placeholder = 'Add a caption…';
      input.maxLength = 200;
      input.setAttribute('aria-label', 'Recording caption');
      const text = document.createElement('span');
      text.className = 'rt-audio-text';
      const planned = document.createElement('div');
      planned.className = 'rt-planned';
      cap.append(input, text, planned);

      // Transcribe: a small button in the player's control row (edit mode only) and a status line below the player
      const trBtn = document.createElement('button');
      trBtn.type = 'button';
      trBtn.className = 'plyr__controls__item plyr__control cn-tr-btn';
      trBtn.title = 'Transcribe this recording into text';
      trBtn.setAttribute('aria-label', 'Transcribe this recording');
      trBtn.innerHTML = `${TR_ICON}<span class="cn-tr-label">Transcribe</span>`;
      trBtn.hidden = true;
      const trRow = document.createElement('div');
      trRow.className = 'rt-tr-status';
      trRow.hidden = true;
      trRow.setAttribute('role', 'status');
      const trText = document.createElement('span');
      trText.className = 'rt-tr-text';
      const trBar = document.createElement('span');
      trBar.className = 'rt-tr-bar';
      const trFill = document.createElement('i');
      trBar.append(trFill);
      const trActs = document.createElement('span');
      trActs.className = 'rt-tr-acts';
      const trMain = document.createElement('button');
      trMain.type = 'button';
      trMain.className = 'rt-tr-act primary';
      const trAlt = document.createElement('button');
      trAlt.type = 'button';
      trAlt.className = 'rt-tr-act';
      trActs.append(trMain, trAlt);
      trRow.append(trText, trBar, trActs);

      dom.append(bar, trRow, cap);
      const downgradeAudio = upgradePlayer(audio, 'audio', trBtn); // after it is in the page: the player wraps the element
      if (!trBtn.closest('.plyr__controls') && !trBtn.parentElement) bar.insertBefore(trBtn, menuBtn); // the plain browser player has no control row (the page is not attached yet, so this asks where the button is, not whether it is shown)

      const setAttrs = (patch: Record<string, unknown>) => {
        const pos = typeof getPos === 'function' ? getPos() : undefined;
        if (pos === undefined) return;
        const cur = editor.state.doc.nodeAt(pos);
        if (!cur) return;
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...cur.attrs, ...patch }));
      };

      const paint = () => {
        const editable = opts.isEditable();
        const src = opts.src(file);
        if (audio.getAttribute('src') !== src) audio.setAttribute('src', src);
        const pending = opts.isPending(file);
        badge.textContent = pending ? 'Not uploaded yet · saved with the note' : '';
        badge.hidden = !pending;
        remove.hidden = !editable;
        const held = opts.isHeld(file);
        remove.disabled = held;
        remove.title = held ? 'Uploading. Press Cancel on the upload card first.' : removeTitle;
        input.hidden = !editable;
        text.hidden = editable || !caption;
        text.textContent = caption;
        if (input.value !== caption) input.value = caption;
        const plan = editable ? plannedName(editor, opts.isRenamable, file) : null;
        planned.hidden = !plan;
        planned.textContent = plan ? `Will be saved as: ${plan}` : '';
        dom.classList.toggle('empty-caption', !caption);
        paintTranscribe(editable);
      };
      const paintTranscribe = (editable: boolean) => {
        const v = opts.transcribe.view(file);
        trBtn.hidden = !v || !editable || v.status !== 'idle';
        trRow.hidden = !v || v.status === 'idle';
        if (!v || v.status === 'idle') return;
        trRow.dataset.status = v.status;
        trText.textContent = v.text;
        trBar.hidden = v.status !== 'running';
        trFill.style.width = `${Math.max(3, Math.min(100, v.percent))}%`;
        trMain.hidden = false;
        trAlt.hidden = false;
        if (v.status === 'running') {
          trMain.textContent = 'Cancel';
          trAlt.hidden = true;
        } else if (v.status === 'ready') {
          trMain.textContent = 'Add to note';
          trAlt.textContent = 'Discard';
        } else {
          trMain.textContent = editable ? 'Try again' : 'Dismiss';
          trAlt.textContent = editable ? 'Dismiss' : '';
          trAlt.hidden = !editable;
        }
      };
      trBtn.addEventListener('click', (e) => {
        e.preventDefault();
        if (!opts.isEditable()) return;
        opts.transcribe.open(file, caption, Number.isFinite(audio.duration) ? audio.duration : 0);
      });
      trMain.addEventListener('click', (e) => {
        e.preventDefault();
        const v = opts.transcribe.view(file);
        if (!v) return;
        if (v.status === 'running') opts.transcribe.cancel(file);
        else if (v.status === 'ready') opts.transcribe.addReady(file);
        else if (opts.isEditable()) opts.transcribe.open(file, caption, Number.isFinite(audio.duration) ? audio.duration : 0);
        else opts.transcribe.dismiss(file);
      });
      trAlt.addEventListener('click', (e) => {
        e.preventDefault();
        opts.transcribe.dismiss(file);
      });

      audio.addEventListener('error', () => {
        badge.hidden = false;
        badge.textContent = 'Recording could not be loaded';
      });
      menuBtn.addEventListener('click', (e) => {
        e.preventDefault();
        const ext = file.includes('.') ? file.slice(file.lastIndexOf('.') + 1).toUpperCase().slice(0, 6) : 'AUDIO';
        // The size is asked for now (one small request), not for every recording when the note opens.
        void opts.size(file).then((n) => {
          openAttachMenu(menuBtn, {
            info: { name: file, detail: n !== null ? `${ext} · ${opts.fmtBytes(n)}` : ext },
            open: () => {
              audio.pause(); // not two sounds at once
              openMediaPlayer({ file, caption, src: opts.src(file), download: opts.downloadSrc(file) }, 'audio');
            },
            download: () => downloadFile(opts.downloadSrc(file), file),
          });
        });
      });
      input.addEventListener('input', () => {
        caption = input.value.replace(/[\r\n]+/g, ' ');
        setAttrs({ caption });
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          const pos = typeof getPos === 'function' ? getPos() : undefined;
          if (pos !== undefined) {
            const size = editor.state.doc.nodeAt(pos)?.nodeSize ?? 1;
            editor.chain().focus().setTextSelection(Math.min(pos + size, editor.state.doc.content.size - 1)).run();
          }
        }
      });
      remove.addEventListener('click', (e) => {
        e.preventDefault();
        const pos = typeof getPos === 'function' ? getPos() : undefined;
        if (pos === undefined) return;
        if (!opts.confirmRemove(file, caption)) return;
        const size = editor.state.doc.nodeAt(pos)?.nodeSize ?? 1;
        editor.view.dispatch(editor.state.tr.delete(pos, pos + size));
        editor.view.focus();
      });

      paint();
      const unsubscribe = opts.subscribe(paint);
      const unsubscribeTr = opts.transcribe.subscribe(paint);

      return {
        dom,
        update: (n) => {
          if (n.type.name !== 'audioClip') return false;
          file = String(n.attrs.file);
          caption = String(n.attrs.caption);
          paint();
          return true;
        },
        // Typing in the caption, playing and removing are handled here, not by the editor.
        stopEvent: (e) => {
          const t = e.target as HTMLElement | null;
          return !!t && (t === input || t === audio || t === remove || t.closest('.rt-audio-bar, .rt-audio-caption, .rt-tr-status') !== null);
        },
        ignoreMutation: () => true,
        destroy: () => {
          unsubscribe();
          unsubscribeTr();
          if (!audio.paused) audio.pause();
          downgradeAudio();
          audio.removeAttribute('src');
        },
      };
    };
  },
});

// ===========================================================================
// Attached videos, pictures and documents: a preview or a card, with an editable caption
// ===========================================================================
export interface MediaFileOptions {
  /** Where to show / open a file from (the browser's copy while it is new, else the cloud storage through the Worker). */
  src: (file: string) => string;
  /** Address that makes the browser download the file under its own name. */
  downloadSrc: (file: string) => string;
  /** True while the file has not been uploaded yet (it goes up with the next Save). */
  /** Cuts a picture that has not been uploaded yet; resolves with the new file name (the picture's file changes to it), or null. */
  crop?: (file: string) => Promise<string | null>;
  isPending: (file: string) => boolean;
  /** True while a Save is uploading the file: it cannot be removed from the note until that Save ends. */
  isHeld: (file: string) => boolean;
  /** True for a new file whose name is still decided by its caption. */
  isRenamable: (file: string) => boolean;
  isEditable: () => boolean;
  confirmRemove: (file: string, caption: string) => boolean;
  /** Size in bytes, or null when it cannot be learned. */
  size: (file: string) => Promise<number | null>;
  subscribe: (fn: () => void) => () => void;
  /** Classifies a file name: 'video' | 'image' | 'file'. */
  kindOf: (file: string) => 'audio' | 'video' | 'image' | 'file';
  isInline: (file: string) => boolean;
  fmtBytes: (n: number) => string;
  /** Pictures as a one-line chip ('chip') or as the full picture ('card'). */
  imageMode: () => 'chip' | 'card';
  /** Where the caption sits under a picture when it has no choice of its own (default: center). */
  captionAlign?: () => 'left' | 'center' | 'right';
}

export const MediaFile = Node.create<MediaFileOptions>({
  name: 'mediaFile',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return {
      src: () => '',
      downloadSrc: () => '',
      isPending: () => false,
      isHeld: () => false,
      isRenamable: () => false,
      isEditable: () => true,
      confirmRemove: () => true,
      size: async () => null,
      subscribe: () => () => undefined,
      kindOf: () => 'file',
      isInline: () => false,
      fmtBytes: (n) => String(n),
      imageMode: () => 'chip',
    };
  },

  addAttributes() {
    return {
      file: { default: '', parseHTML: (el: HTMLElement) => el.getAttribute('data-file') ?? '' },
      caption: { default: '', parseHTML: (el: HTMLElement) => el.getAttribute('data-caption') ?? '' },
    };
  },

  parseHTML() {
    return [{ tag: 'figure[data-media-file]' }];
  },

  renderHTML({ node }) {
    return ['figure', { 'data-media-file': '', 'data-file': String(node.attrs.file), 'data-caption': String(node.attrs.caption) }];
  },

  renderText({ node }) {
    return `[file: ${node.attrs.caption || node.attrs.file}]`;
  },

  addNodeView() {
    const opts = this.options;
    return ({ node: initial, editor, getPos }) => {
      let file = String(initial.attrs.file);
      let caption = String(initial.attrs.caption);
      let shownKind = '';

      const dom = document.createElement('figure');
      dom.className = 'rt-media';
      dom.contentEditable = 'false';
      dom.setAttribute('data-media-file', '');

      const preview = document.createElement('div');
      preview.className = 'rt-media-preview';

      const card = document.createElement('div');
      card.className = 'rt-media-card';
      const icon = document.createElement('span');
      icon.className = 'rt-media-icon';
      const info = document.createElement('div');
      info.className = 'rt-media-info';
      const nameEl = document.createElement('div');
      nameEl.className = 'rt-media-name';
      const meta = document.createElement('div');
      meta.className = 'rt-media-meta';
      const typeBadge = document.createElement('span');
      typeBadge.className = 'rt-media-type';
      const sizeEl = document.createElement('span');
      sizeEl.className = 'rt-media-size';
      meta.append(typeBadge, sizeEl);
      info.append(nameEl, meta);
      const badge = document.createElement('span');
      badge.className = 'rt-audio-badge';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'rt-audio-remove';
      remove.textContent = '✕';
      remove.title = 'Remove this file from the note';
      const removeTitle = remove.title;
      remove.setAttribute('aria-label', 'Remove file');
      const menuBtn = document.createElement('button');
      menuBtn.type = 'button';
      menuBtn.className = 'rt-chip-menu';
      menuBtn.textContent = '⋯';
      menuBtn.title = 'Details, open, copy or download';
      menuBtn.setAttribute('aria-label', 'Attachment actions');
      menuBtn.setAttribute('aria-haspopup', 'menu');
      dom.classList.add('chip');
      card.append(icon, info, menuBtn, badge, remove);

      const cap = document.createElement('div');
      cap.className = 'rt-audio-caption';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'rt-audio-input';
      input.placeholder = 'Add a caption…';
      input.maxLength = 200;
      input.setAttribute('aria-label', 'Caption');
      const text = document.createElement('span');
      text.className = 'rt-audio-text';
      const planned = document.createElement('div');
      planned.className = 'rt-planned';
      cap.append(input, text, planned);

      dom.append(preview, card, cap);

      const posOf = () => (typeof getPos === 'function' ? getPos() : undefined);
      const setAttrs = (patch: Record<string, unknown>) => {
        const pos = posOf();
        if (pos === undefined) return;
        const cur = editor.state.doc.nodeAt(pos);
        if (!cur) return;
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...cur.attrs, ...patch }));
      };

      const ICONS: Record<string, string> = { video: '🎬', image: '🖼️', file: '📄' };
      let downgradeVideo: (() => void) | null = null;
      let stopLazy: (() => void) | null = null;
      const buildPreview = (kind: string, src: string, chip: boolean) => {
        downgradeVideo?.();
        downgradeVideo = null;
        stopLazy?.();
        stopLazy = null;
        preview.textContent = '';
        preview.hidden = kind === 'file' || chip;
        dom.classList.remove('pic-sized');
        dom.style.removeProperty('--pic-w');
        dom.style.removeProperty('--pic-ar');
        if (chip) return; // a chip loads no picture until it is opened or hovered
        if (kind === 'video') {
          const v = document.createElement('video');
          v.controls = true;
          v.preload = 'none'; // only the first moments (metadata) are fetched, and only once the video is on screen
          v.setAttribute('src', src);
          stopLazy = lazyMetadata(preview, v);
          v.addEventListener('error', () => {
            badge.hidden = false;
            badge.textContent = 'Could not be loaded in the browser (use Download)';
          });
          fixUnknownDuration(v);
          preview.append(v);
          downgradeVideo = upgradePlayer(v, 'video');
        } else if (kind === 'image') {
          const img = document.createElement('img');
          img.alt = caption || file;
          img.loading = 'lazy'; // a note with many pictures only fetches the ones you scroll to
          img.decoding = 'async';
          img.setAttribute('src', src);
          img.addEventListener('error', () => {
            badge.hidden = false;
            badge.textContent = 'Picture could not be loaded';
          });
          // Once its size is known the box fits the picture, which is shown at its own size (sharp) unless the page or the
          // window is too small for it.
          img.addEventListener('load', () => {
            if (!img.isConnected || !img.naturalWidth || !img.naturalHeight) return;
            dom.style.setProperty('--pic-w', `${img.naturalWidth}px`);
            dom.style.setProperty('--pic-ar', String(img.naturalWidth / img.naturalHeight));
            dom.classList.add('pic-sized');
          });
          preview.append(img);
        }
      };

      let sizeFor = '';
      let chipNow = false;
      let stopSizeWatch: (() => void) | null = null;
      const paint = () => {
        const editable = opts.isEditable();
        const kind = opts.kindOf(file);
        const src = opts.src(file);
        const chip = kind === 'image' && opts.imageMode() === 'chip';
        chipNow = chip;
        const sig = `${kind}|${file}|${chip}`;
        const media = preview.querySelector('video,img');
        if (sig !== shownKind) {
          shownKind = sig;
          buildPreview(kind, src, chip);
        } else if (media && media.getAttribute('src') !== src) {
          media.setAttribute('src', src);
        }
        dom.setAttribute('data-kind', kind);
        icon.textContent = ICONS[kind] ?? '📄';
        nameEl.textContent = file;
        nameEl.title = file;
        const ext = file.includes('.') ? file.slice(file.lastIndexOf('.') + 1).toUpperCase() : 'FILE';
        typeBadge.textContent = ext.slice(0, 6);
        if (sizeFor !== src) {
          sizeFor = src;
          sizeEl.textContent = '';
          stopSizeWatch?.();
          const load = () =>
            void opts.size(file).then((n) => {
              if (sizeFor === src && n !== null) sizeEl.textContent = opts.fmtBytes(n);
            });
          // A note with 100 attachments must not ask for 100 sizes when it opens: ask when a row scrolls into view.
          stopSizeWatch = whenVisible(dom, load);
        }
        const pending = opts.isPending(file);
        if (pending || !badge.textContent?.startsWith('Could not') ) {
          badge.textContent = pending ? 'Not uploaded yet · saved with the note' : '';
          badge.hidden = !pending;
        }
        remove.hidden = !editable;
        const held = opts.isHeld(file);
        remove.disabled = held;
        remove.title = held ? 'Uploading. Press Cancel on the upload card first.' : removeTitle;
        input.hidden = !editable;
        text.hidden = editable;
        text.textContent = caption || file;
        text.classList.add('rt-chip-name');
        icon.classList.add('rt-chip-icon');
        dom.classList.toggle('is-image', kind === 'image');
        for (const t of [icon, text]) {
          if (t === icon || !editable) {
            t.setAttribute('role', 'button');
            t.tabIndex = 0;
            t.setAttribute('aria-haspopup', 'menu');
          } else {
            t.removeAttribute('role');
            t.removeAttribute('tabindex');
            t.removeAttribute('aria-haspopup');
          }
        }
        if (input.value !== caption) input.value = caption;
        const plan = editable ? plannedName(editor, opts.isRenamable, file) : null;
        planned.hidden = !plan;
        planned.textContent = plan ? `Will be saved as: ${plan}` : '';
      };

      input.addEventListener('input', () => {
        caption = input.value.replace(/[\r\n]+/g, ' ');
        setAttrs({ caption });
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          const pos = posOf();
          if (pos !== undefined) {
            const size = editor.state.doc.nodeAt(pos)?.nodeSize ?? 1;
            editor.chain().focus().setTextSelection(Math.min(pos + size, editor.state.doc.content.size - 1)).run();
          }
        }
      });
      // ---- chip: menu, viewer, hover preview ----
      const pictureRef = (): PictureRef => ({ file, caption, src: opts.src(file), download: opts.downloadSrc(file) });
      const viewer = () => {
        const list: PictureRef[] = [];
        editor.state.doc.descendants((n) => {
          if (n.type.name !== 'mediaFile' && n.type.name !== 'pictureFile') return true;
          const f = String(n.attrs.file);
          if (opts.kindOf(f) === 'image' && opts.src(f)) list.push({ file: f, caption: String(n.attrs.caption), src: opts.src(f), download: opts.downloadSrc(f) });
          return false;
        });
        openLightbox(list, Math.max(0, list.findIndex((p) => p.file === file)));
      };
      const showMenu = (anchor: HTMLElement) => {
        const kind = opts.kindOf(file);
        const ext = file.includes('.') ? file.slice(file.lastIndexOf('.') + 1).toUpperCase().slice(0, 6) : 'FILE';
        const size = sizeEl.textContent;
        openAttachMenu(anchor, {
          info: { name: file, detail: size ? `${ext} · ${size}` : ext },
          // no Open here: clicking the caption (or the icon) already opens it
          copy: kind === 'image' ? () => copyPicture(opts.src(file)) : undefined,
          download: () => downloadFile(opts.downloadSrc(file), file),
        });
      };
      menuBtn.addEventListener('click', (e) => {
        e.preventDefault();
        showMenu(menuBtn);
      });
      for (const t of [icon, text]) {
        // The caption is a link: a picture opens in the viewer, a video or recording in the player overlay, a PDF in a new tab.
        // A file a browser cannot show (Word, Excel…) has nothing to open, so it shows the ⋯ menu instead. The ⋯ button holds the extras (details, Copy, Download).
        const activate = () => {
          const kind = opts.kindOf(file);
          if (kind === 'image' && opts.src(file)) viewer();
          else if ((kind === 'video' || kind === 'audio') && opts.src(file)) {
            preview.querySelectorAll('video').forEach((v) => v.pause()); // not two sounds at once
            openMediaPlayer(pictureRef(), kind);
          } else if (opts.isInline(file) && opts.src(file)) openInTab(opts.src(file));
          else showMenu(t);
        };
        t.addEventListener('click', (e) => {
          e.preventDefault();
          activate();
        });
        t.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          }
        });
      }
      // In "Full picture" mode a click on the picture itself opens the viewer too.
      preview.addEventListener('click', (e) => {
        if ((e.target as HTMLElement | null)?.tagName === 'IMG') {
          e.preventDefault();
          viewer();
        }
      });
      const stopHover = [icon, text].map((t) => attachHoverPreview(t, () => (chipNow && pictureRef().src ? pictureRef() : null)));

      remove.addEventListener('click', (e) => {
        e.preventDefault();
        const pos = posOf();
        if (pos === undefined) return;
        if (!opts.confirmRemove(file, caption)) return;
        const size = editor.state.doc.nodeAt(pos)?.nodeSize ?? 1;
        editor.view.dispatch(editor.state.tr.delete(pos, pos + size));
        editor.view.focus();
      });

      paint();
      const unsubscribe = opts.subscribe(paint);

      return {
        dom,
        update: (n) => {
          if (n.type.name !== 'mediaFile') return false;
          file = String(n.attrs.file);
          caption = String(n.attrs.caption);
          paint();
          return true;
        },
        stopEvent: (e) => {
          const t = e.target as HTMLElement | null;
          return !!t && t.closest('.rt-media-preview, .rt-media-card, .rt-audio-caption') !== null;
        },
        ignoreMutation: () => true,
        destroy: () => {
          unsubscribe();
          stopSizeWatch?.();
          stopHover.forEach((f) => f());
          downgradeVideo?.();
          preview.querySelectorAll('video').forEach((v) => {
            if (!v.paused) v.pause();
            v.removeAttribute('src');
          });
        },
      };
    };
  },
});


// ===========================================================================
// Pictures: they sit in a line of text like a character (several in one row, Enter starts a new line, Backspace joins)
// ===========================================================================
/** A picture's width as CSS: a share of the line, less the small gap to the next picture (so two at 50% fill one line). */
const GAP_PX = () => 0.5 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
const widthCss = (pct: number) => `calc(${pct}% - 0.5rem)`;

export const PictureFile = Node.create<MediaFileOptions>({
  name: 'pictureFile',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return {
      src: () => '',
      downloadSrc: () => '',
      isPending: () => false,
      isHeld: () => false,
      isRenamable: () => false,
      isEditable: () => true,
      confirmRemove: () => true,
      size: async () => null,
      subscribe: () => () => undefined,
      kindOf: () => 'image',
      isInline: () => false,
      fmtBytes: (n) => String(n),
      imageMode: () => 'chip',
    };
  },

  addAttributes() {
    return {
      file: { default: '', parseHTML: (el: HTMLElement) => el.getAttribute('data-file') ?? '' },
      caption: { default: '', parseHTML: (el: HTMLElement) => el.getAttribute('data-caption') ?? '' },
      /** Width in % of the line (10-100); null = the picture's own size. */
      width: { default: null, parseHTML: (el: HTMLElement) => cleanPictureWidth(el.getAttribute('data-width')) ?? null },
      stretch: { default: null, parseHTML: (el: HTMLElement) => cleanPictureStretch(el.getAttribute('data-stretch')) ?? null },
      /** How the caption looks, e.g. `center,bold` (see cleanCapStyle); null = the default look. */
      cap: { default: null, parseHTML: (el: HTMLElement) => cleanCapStyle(el.getAttribute('data-cap')) ?? null },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-picture-file]' }];
  },

  renderHTML({ node }) {
    const w = cleanPictureWidth(node.attrs.width);
    const st = w ? cleanPictureStretch(node.attrs.stretch) : undefined;
    const cs = cleanCapStyle(node.attrs.cap);
    return ['span', { 'data-picture-file': '', 'data-file': String(node.attrs.file), 'data-caption': String(node.attrs.caption), ...(w ? { 'data-width': String(w) } : {}), ...(st ? { 'data-stretch': String(st) } : {}), ...(cs ? { 'data-cap': cs } : {}) }];
  },

  renderText({ node }) {
    return `[picture: ${node.attrs.caption || node.attrs.file}]`;
  },

  addNodeView() {
    const opts = this.options;
    return ({ node: initial, editor, getPos }) => {
      let file = String(initial.attrs.file);
      let caption = String(initial.attrs.caption);
      let width = cleanPictureWidth(initial.attrs.width) ?? null;
      let stretch = (width ? cleanPictureStretch(initial.attrs.stretch) : undefined) ?? 100;
      let capStyle: CapStyle = parseCapStyle(initial.attrs.cap) ?? {};

      const dom = document.createElement('span');
      dom.className = 'rt-media rt-pic is-image';
      dom.contentEditable = 'false';
      dom.setAttribute('data-picture-file', '');
      dom.setAttribute('data-kind', 'image');

      const preview = document.createElement('span');
      preview.className = 'rt-media-preview rt-pic-preview';
      // The <img> exists only in "Full picture" mode, so a one-line chip loads no picture.
      let img: HTMLImageElement | null = null;

      // Copy and remove: on the picture's corner (shown on hover) in "Full picture" mode, in the row in "One line" mode.
      const tools = document.createElement('span');
      tools.className = 'rt-pic-tools';
      const icon = document.createElement('span');
      icon.className = 'rt-chip-icon rt-pic-icon';
      icon.textContent = '🖼️';
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'rt-pic-copy';
      copyBtn.textContent = 'Copy';
      copyBtn.title = 'Copy the picture';
      copyBtn.setAttribute('aria-label', 'Copy picture');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'rt-audio-remove rt-pic-remove';
      remove.textContent = '✕';
      remove.title = 'Remove this picture from the note';
      const removeTitle = remove.title;
      remove.setAttribute('aria-label', 'Remove picture');
      const cropBtn = document.createElement('button');
      cropBtn.type = 'button';
      cropBtn.className = 'rt-pic-crop';
      cropBtn.textContent = 'Crop';
      cropBtn.title = 'Cut the picture before it is saved';
const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'rt-pic-reset';
      resetBtn.textContent = 'Reset';
      resetBtn.title = "Back to the picture's own size";
      // Touch screen only (Edit mode): Size shows one big drag handle on the picture's corner; Aa opens the caption bar (no text selection needed)
      const sizeBtn = document.createElement('button');
      sizeBtn.type = 'button';
      sizeBtn.className = 'rt-pic-size';
      sizeBtn.textContent = 'Size';
      sizeBtn.title = 'Drag the corner to change the size of the picture';
      const aaBtn = document.createElement('button');
      aaBtn.type = 'button';
      aaBtn.className = 'rt-pic-aa';
      aaBtn.textContent = 'Aa';
      aaBtn.title = 'Style the caption';
      aaBtn.setAttribute('aria-label', 'Caption style');
      tools.append(copyBtn, cropBtn, sizeBtn, aaBtn, resetBtn, remove);
      const touchHandle = document.createElement('span');
      touchHandle.className = 'rt-pic-thandle';
      touchHandle.setAttribute('aria-label', 'Drag to resize');
      const touchPct = document.createElement('span');
      touchPct.className = 'rt-pic-tpct';
      const coarse = () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
      let touchSize = false;
      let touchBarOn = false;
      // Corner handles (shown on a selected picture with a mouse): they keep the picture's proportions
      const handles = (['nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w'] as const).map((corner) => {
        const h = document.createElement('span');
        h.className = `rt-pic-handle ${corner}`;
        h.setAttribute('data-corner', corner);
        return h;
      });

      const badge = document.createElement('span');
      badge.className = 'rt-audio-badge';
      badge.hidden = true;
      const cap = document.createElement('span');
      cap.className = 'rt-audio-caption rt-pic-caption';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'rt-audio-input';
      input.placeholder = 'Add a caption…';
      input.maxLength = 200;
      input.setAttribute('aria-label', 'Caption');
      const text = document.createElement('span');
      text.className = 'rt-audio-text rt-chip-name';
      cap.append(input, text);
      const planned = document.createElement('span');
      planned.className = 'rt-planned';
      dom.append(preview, icon, cap, tools, badge, planned, ...handles, touchHandle, touchPct);

      const posOf = () => (typeof getPos === 'function' ? getPos() : undefined);
      const setAttrs = (patch: Record<string, unknown>) => {
        const pos = posOf();
        if (pos === undefined) return;
        const cur = editor.state.doc.nodeAt(pos);
        if (!cur) return;
        const wasSelected = editor.state.selection instanceof NodeSelection && editor.state.selection.from === pos;
        const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...cur.attrs, ...patch });
        // a picture that was selected (its handles showing) stays selected, so it can be adjusted again right away
        editor.view.dispatch(wasSelected ? tr.setSelection(NodeSelection.create(tr.doc, pos)) : tr);
      };
      const pictureRef = (): PictureRef => ({ file, caption, src: opts.src(file), download: opts.downloadSrc(file) });
      const viewer = () => {
        const list: PictureRef[] = [];
        editor.state.doc.descendants((n) => {
          if (n.type.name !== 'mediaFile' && n.type.name !== 'pictureFile') return true;
          const f = String(n.attrs.file);
          if (opts.kindOf(f) === 'image' && opts.src(f)) list.push({ file: f, caption: String(n.attrs.caption), src: opts.src(f), download: opts.downloadSrc(f) });
          return false;
        });
        openLightbox(list, Math.max(0, list.findIndex((p) => p.file === file)));
      };

      // A stretched picture keeps the width of its box and changes only its height: its own proportion times `pct` / 100.
      const applyStretch = (pct: number) => {
        if (!img) return;
        const nw = img.naturalWidth;
        const nh = img.naturalHeight;
        if (pct !== 100 && nw > 0 && nh > 0) {
          img.style.aspectRatio = `${nw} / ${(nh * pct) / 100}`;
          img.style.objectFit = 'fill';
        } else {
          img.style.aspectRatio = '';
          img.style.objectFit = '';
        }
      };

      let chipNow = false;
      let shownSrc = '';
      const paint = () => {
        const editable = opts.isEditable();
        const src = opts.src(file);
        const chip = opts.imageMode() === 'chip';
        chipNow = chip;
        dom.classList.toggle('pic-chip', chip);
        const ca = capStyle.align ?? opts.captionAlign?.() ?? 'center';
        dom.classList.toggle('cap-left', ca === 'left');
        dom.classList.toggle('cap-center', ca === 'center');
        dom.classList.toggle('cap-right', ca === 'right');
        dom.classList.toggle('cap-b', !!capStyle.bold);
        dom.classList.toggle('cap-i', !!capStyle.italic);
        dom.classList.toggle('cap-u', !!capStyle.underline);
        dom.classList.toggle('cap-s', !!capStyle.strike);
        preview.hidden = chip;
        icon.hidden = !chip;
        if (chip) {
          if (img) {
            img.remove();
            img = null;
            shownSrc = '';
          }
        } else if (!img || shownSrc !== src) {
          if (!img) {
            img = document.createElement('img');
            img.loading = 'lazy'; // a note with many pictures only fetches the ones you scroll to
            img.decoding = 'async';
            img.addEventListener('load', () => applyStretch(stretch));
            img.addEventListener('error', () => {
              badge.hidden = false;
              badge.textContent = 'Picture could not be loaded';
            });
            preview.append(img);
          }
          shownSrc = src;
          img.setAttribute('src', src);
        }
        if (img) img.alt = caption || file;
        const pending = opts.isPending(file);
        if (pending || !badge.textContent?.startsWith('Could not')) {
          badge.textContent = pending ? 'Not uploaded yet' : '';
          badge.title = pending ? 'Not uploaded yet · saved with the note' : '';
          badge.hidden = !pending;
        }
        remove.hidden = !editable;
        const held = opts.isHeld(file);
        remove.disabled = held;
        remove.title = held ? 'Uploading. Press Cancel on the upload card first.' : removeTitle;
        resetBtn.hidden = !editable || chip || width === null;
        cropBtn.hidden = !editable || chip || !pending || !opts.crop || (typeof window.matchMedia === 'function' && !window.matchMedia('(pointer: fine)').matches);
        for (const h of handles) h.hidden = !editable || chip;
        const touchTools = editable && !chip && coarse();
        sizeBtn.hidden = !touchTools;
        aaBtn.hidden = !touchTools;
        if (!touchTools) {
          touchSize = false;
          closeTouchBar();
        }
        dom.classList.toggle('pic-touch-size', touchSize);
        sizeBtn.textContent = touchSize ? 'Done' : 'Size';
        sizeBtn.classList.toggle('on', touchSize);
        if (touchSize) touchPct.textContent = `${width ?? '100'}%`;
        dom.style.width = !chip && width !== null ? widthCss(width) : '';
        dom.classList.toggle('pic-sized', !chip && width !== null);
        applyStretch(stretch);
        input.hidden = !editable;
        text.hidden = editable;
        text.textContent = caption || file;
        // In a row of text the caption box would be a wide empty field: it is shown only when the caption is being used.
        dom.classList.toggle('pic-uncaptioned', !editable && !caption);
        for (const t of [icon, text]) {
          if (t === icon || !editable) {
            t.setAttribute('role', 'button');
            t.tabIndex = 0;
          } else {
            t.removeAttribute('role');
            t.removeAttribute('tabindex');
          }
        }
        if (input.value !== caption) input.value = caption;
        const plan = editable ? plannedName(editor, opts.isRenamable, file) : null;
        planned.hidden = !plan;
        planned.textContent = plan ? `Will be saved as: ${plan}` : '';
      };

      // The caption bar (mouse only): shown above the caption while some of its text is selected; its buttons style the whole caption.
      const barOwner = {};
      const stateNow = (): CapBarState => ({
        align: capStyle.align ?? opts.captionAlign?.() ?? 'center',
        bold: !!capStyle.bold,
        italic: !!capStyle.italic,
        underline: !!capStyle.underline,
        strike: !!capStyle.strike,
        own: formatCapStyle(capStyle) !== undefined,
      });
      const onBarAction = (a: CapBarAction) => {
        const next: CapStyle = { ...capStyle };
        if ('reset' in a) {
          setAttrs({ cap: null });
          return;
        }
        if ('align' in a) next.align = a.align;
        else next[a.toggle] = !next[a.toggle] || undefined;
        setAttrs({ cap: formatCapStyle(next) ?? null });
      };
      // Touch: the Aa button shows the same bar (no text selection needed, so the phone's own copy/paste menu never gets in the way)
      const outsideTouchBar = (ev: Event) => {
        const t = ev.target as HTMLElement | null;
        if (t && (aaBtn.contains(t) || t.closest?.('.rt-cap-bar'))) return;
        closeTouchBar();
      };
      const closeTouchBar = () => {
        if (!touchBarOn) return;
        touchBarOn = false;
        aaBtn.classList.remove('on');
        document.removeEventListener('pointerdown', outsideTouchBar, true);
        hideCaptionBar(barOwner);
      };
      aaBtn.addEventListener('click', (e) => {
        e.preventDefault();
        if (touchBarOn) return closeTouchBar();
        touchSize = false;
        paint();
        touchBarOn = true;
        aaBtn.classList.add('on');
        showCaptionBar(barOwner, input, stateNow(), onBarAction);
        document.addEventListener('pointerdown', outsideTouchBar, true);
      });
      const syncBar = () => {
        if (touchBarOn) return;
        const fine = typeof window.matchMedia !== 'function' || window.matchMedia('(pointer: fine)').matches;
        const selected = document.activeElement === input && input.selectionStart !== input.selectionEnd;
        if (opts.isEditable() && fine && !input.hidden && selected) showCaptionBar(barOwner, input, stateNow(), onBarAction);
        else hideCaptionBar(barOwner);
      };
      for (const ev of ['select', 'mouseup', 'keyup', 'blur'] as const) input.addEventListener(ev, syncBar);
      input.addEventListener('input', () => {
        caption = input.value.replace(/[\r\n]+/g, ' ');
        setAttrs({ caption });
        syncBar();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          const pos = posOf();
          if (pos !== undefined) {
            const size = editor.state.doc.nodeAt(pos)?.nodeSize ?? 1;
            editor.chain().focus().setTextSelection(Math.min(pos + size, editor.state.doc.content.size - 1)).run();
          }
        }
      });
      copyBtn.addEventListener('click', (e) => {
        e.preventDefault();
        void copyPicture(opts.src(file)).then((ok) => {
          const why = copyFailReason();
          copyBtn.textContent = ok ? 'Copied ✓' : why ? `Could not copy (${why})` : 'Could not copy';
          window.setTimeout(() => (copyBtn.textContent = 'Copy'), ok ? 1800 : 5000);
        });
      });
      for (const t of [icon, text]) {
        t.addEventListener('click', (e) => {
          e.preventDefault();
          if (opts.src(file)) viewer();
        });
        t.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (opts.src(file)) viewer();
          }
        });
      }
      // In "Full picture" mode: with a mouse in Edit mode a click selects the picture (its corner handles appear) and a double
      // click opens the viewer; in Display mode, and on a touch screen, a click opens the viewer.
      const selectsOnClick = () => opts.isEditable() && (typeof window.matchMedia !== 'function' || window.matchMedia('(pointer: fine)').matches);
      preview.addEventListener('click', (e) => {
        if ((e.target as HTMLElement | null)?.tagName !== 'IMG') return;
        e.preventDefault();
        if (!selectsOnClick()) return viewer();
        const pos = posOf();
        if (pos !== undefined) editor.chain().focus().setNodeSelection(pos).run();
      });
      preview.addEventListener('dblclick', (e) => {
        if ((e.target as HTMLElement | null)?.tagName !== 'IMG' || !selectsOnClick()) return;
        e.preventDefault();
        viewer();
      });
      resetBtn.addEventListener('click', (e) => {
        e.preventDefault();
        setAttrs({ width: null, stretch: null });
      });
      cropBtn.addEventListener('click', (e) => {
        e.preventDefault();
        void opts.crop?.(file).then((name) => {
          if (name) setAttrs({ file: name });
          cropBtn.blur(); // the button sits inside the editor, so the editor only really takes focus once it lets go
          editor.view.focus(); // Ctrl+Z / Ctrl+Y work right away
        });
      });
      // Dragging a handle. A corner keeps the proportions; a side handle stretches: left / right changes only the width, top / bottom
      // only the height. The width is in whole % of the line, the stretch in % of the picture's own proportion; both are saved
      // when the button is released.
      const startDrag = (e: PointerEvent, which: string) => {
          if (e.button !== 0 || !opts.isEditable()) return;
          e.preventDefault();
          e.stopPropagation();
          const line = dom.parentElement?.clientWidth || dom.offsetWidth;
          const startX = e.clientX;
          const startY = e.clientY;
          const startW = dom.offsetWidth;
          const startH = img?.offsetHeight || dom.offsetHeight;
          const startStretch = stretch;
          const toPct = (w: number) => Math.max(10, Math.min(100, Math.round(((w + GAP_PX()) / line) * 100)));
          let pct = width ?? toPct(startW);
          let st = startStretch;
          const move = (ev: PointerEvent) => {
            const dx = (which.includes('w') ? -1 : 1) * (ev.clientX - startX);
            const dy = (which.includes('n') ? -1 : 1) * (ev.clientY - startY);
            if (which === 'n' || which === 's') {
              st = Math.max(25, Math.min(400, Math.round((startStretch * (startH + dy)) / startH)));
            } else {
              pct = toPct(startW + dx);
              if (which === 'e' || which === 'w') {
                // only the width changes: the height stays as it is
                const w = (pct / 100) * line - GAP_PX();
                st = Math.max(25, Math.min(400, Math.round((startStretch * startW) / Math.max(20, w))));
              }
            }
            dom.style.width = widthCss(pct);
            touchPct.textContent = `${pct}%`;
            applyStretch(st);
          };
          const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            dom.classList.remove('pic-resizing');
            setAttrs({ width: pct, stretch: st === 100 ? null : st });
          };
          dom.classList.add('pic-resizing');
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
          window.addEventListener('pointercancel', up);
      };
      for (const h of handles) h.addEventListener('pointerdown', (e) => startDrag(e, h.getAttribute('data-corner')!));
      // Touch: the one big handle on the bottom-right corner keeps the proportions, like a corner handle with a mouse
      touchHandle.addEventListener('pointerdown', (e) => startDrag(e, 'se'));
      sizeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        touchSize = !touchSize;
        closeTouchBar();
        paint();
      });
      const stopHover = [icon, text].map((t) => attachHoverPreview(t, () => (chipNow && pictureRef().src ? pictureRef() : null)));
      remove.addEventListener('click', (e) => {
        e.preventDefault();
        const pos = posOf();
        if (pos === undefined) return;
        if (!opts.confirmRemove(file, caption)) return;
        const size = editor.state.doc.nodeAt(pos)?.nodeSize ?? 1;
        editor.view.dispatch(editor.state.tr.delete(pos, pos + size));
        editor.view.focus();
      });

      paint();
      const unsubscribe = opts.subscribe(paint);

      return {
        dom,
        update: (n) => {
          if (n.type.name !== 'pictureFile') return false;
          file = String(n.attrs.file);
          caption = String(n.attrs.caption);
          width = cleanPictureWidth(n.attrs.width) ?? null;
          stretch = (width ? cleanPictureStretch(n.attrs.stretch) : undefined) ?? 100;
          capStyle = parseCapStyle(n.attrs.cap) ?? {};
          paint();
          if (touchBarOn) showCaptionBar(barOwner, input, stateNow(), onBarAction);
          else if (document.activeElement === input) syncBar();
          return true;
        },
        stopEvent: (e) => {
          const t = e.target as HTMLElement | null;
          return !!t && t.closest('.rt-pic-preview, .rt-pic-icon, .rt-pic-caption, .rt-pic-tools, .rt-pic-handle, .rt-pic-thandle') !== null;
        },
        ignoreMutation: () => true,
        destroy: () => {
          closeTouchBar();
          hideCaptionBar(barOwner);
          unsubscribe();
          stopHover.forEach((f) => f());
        },
      };
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Find in note: highlights every occurrence of the search words and steps through them
// ---------------------------------------------------------------------------------------------------------------------
export interface FindMatch {
  from: number;
  to: number;
  /** The match is the caption of an attachment (the whole attachment row is marked). */
  node?: boolean;
}
export interface FindOptions {
  /** Capitals must match. */
  matchCase: boolean;
  /** A match may not be a part of a longer word. */
  wholeWords: boolean;
}
const NO_FIND_OPTS: FindOptions = { matchCase: false, wholeWords: false };
interface FindState {
  words: string[];
  opts: FindOptions;
  matches: FindMatch[];
  current: number;
  deco: DecorationSet;
}
export const findKey = new PluginKey<FindState>('rtFind');

/**
 * All places in the document where any of the terms occurs, in document order. A term with spaces is a phrase (any run of
 * spaces matches). Formatting boundaries do not break a word, but a paragraph ends a match.
 */
export function findMatches(doc: import('@tiptap/pm/model').Node, words: string[], opts: FindOptions = NO_FIND_OPTS): FindMatch[] {
  const out: FindMatch[] = [];
  if (words.length === 0) return out;
  doc.descendants((block, pos) => {
    if (block.type.name === 'mediaFile' || block.type.name === 'audioClip' || block.type.name === 'embed') {
      // An attachment's caption is not document text; the whole row counts as one match.
      const cap = String(block.attrs.caption ?? '');
      if (cap && termRanges(cap, words, opts).length > 0) out.push({ from: pos, to: pos + block.nodeSize, node: true });
      return false;
    }
    if (!block.isTextblock) return true;
    // A picture in the line: its caption counts as one match (the picture is marked), like a block attachment
    block.forEach((child, offset) => {
      if (child.type.name !== 'pictureFile') return;
      const cap = String(child.attrs.caption ?? '');
      if (cap && termRanges(cap, words, opts).length > 0) out.push({ from: pos + 1 + offset, to: pos + 1 + offset + child.nodeSize, node: true });
    });
    let text = '';
    const segs: { at: number; pos: number }[] = [];
    block.forEach((child, offset) => {
      segs.push({ at: text.length, pos: pos + 1 + offset });
      text += child.isText ? child.text! : '\u0000'.repeat(Math.max(1, child.nodeSize));
    });
    const mapPos = (i: number) => {
      let s = segs[0]!;
      for (const g of segs) if (g.at <= i) s = g;
      return s.pos + (i - s.at);
    };
    const taken = termRanges(text, words, opts);
    taken.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    let end = -1;
    for (const [a, b] of taken) {
      if (a < end) continue;
      end = b;
      out.push({ from: mapPos(a), to: mapPos(b - 1) + 1 });
    }
    return false;
  });
  out.sort((a, b) => a.from - b.from);
  return out;
}

function buildFind(doc: import('@tiptap/pm/model').Node, words: string[], current: number, opts: FindOptions): FindState {
  const matches = findMatches(doc, words, opts);
  const cur = matches.length ? Math.max(0, Math.min(current, matches.length - 1)) : -1;
  const deco = DecorationSet.create(
    doc,
    matches.map((m, i) =>
      m.node
        ? Decoration.node(m.from, m.to, { class: i === cur ? 'rt-find-node rt-find-current' : 'rt-find-node' })
        : Decoration.inline(m.from, m.to, { class: i === cur ? 'rt-find rt-find-current' : 'rt-find' }),
    ),
  );
  return { words, opts, matches, current: cur, deco };
}

export const FindInNote = Extension.create({
  name: 'findInNote',
  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findKey,
        state: {
          init: () => ({ words: [], opts: NO_FIND_OPTS, matches: [], current: -1, deco: DecorationSet.empty }),
          apply(tr, prev) {
            const meta = tr.getMeta(findKey) as { words: string[]; current: number; opts?: FindOptions } | undefined;
            if (meta) return buildFind(tr.doc, meta.words, meta.current, meta.opts ?? prev.opts);
            if (tr.docChanged && prev.words.length) return buildFind(tr.doc, prev.words, prev.current, prev.opts);
            return prev;
          },
        },
        props: {
          decorations: (state) => findKey.getState(state)?.deco ?? DecorationSet.empty,
        },
      }),
    ];
  },
});

export interface FindResult {
  count: number;
  /** 1-based number of the highlighted match, 0 when there is none. */
  current: number;
}

/** Sets the words to highlight (empty = clear) and which match is the current one. Returns how many there are. */
export function setFind(editor: Editor, words: string[], current = 0, scroll = true, opts?: FindOptions): FindResult {
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { words, current, opts }).setMeta('addToHistory', false));
  const st = findKey.getState(editor.state)!;
  if (scroll && st.current >= 0) {
    const m = st.matches[st.current]!;
    revealPos(editor, m.from); // a match inside a folded section opens it
    try {
      const dom = m.node ? editor.view.nodeDOM(m.from) : editor.view.domAtPos(m.from).node;
      const el = dom && dom.nodeType === 3 ? dom.parentElement : (dom as HTMLElement | null);
      el?.scrollIntoView?.({ block: 'center' });
    } catch {
      /* position not in the DOM yet */
    }
  }
  return { count: st.matches.length, current: st.current + 1 };
}

/** Moves to the next (+1) or previous (-1) match, wrapping around. */
export function stepFind(editor: Editor, dir: 1 | -1): FindResult {
  const st = findKey.getState(editor.state);
  if (!st || st.matches.length === 0) return { count: 0, current: 0 };
  const next = (st.current + dir + st.matches.length) % st.matches.length;
  return setFind(editor, st.words, next);
}


// ---------------------------------------------------------------------------------------------------------------------
// Paragraph alignment and line spacing (Word-style). Shown with data attributes so the page's style rules need no inline styles.
// ---------------------------------------------------------------------------------------------------------------------
export const ParaFormat = Extension.create({
  name: 'paraFormat',

  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading'],
        attributes: {
          textAlign: {
            default: null,
            parseHTML: (el: HTMLElement) => {
              const v = el.getAttribute('data-align');
              return PARA_ALIGNS.includes(v as ParaAlign) ? v : null;
            },
            renderHTML: (attrs: Record<string, unknown>) => (attrs.textAlign ? { 'data-align': String(attrs.textAlign) } : {}),
          },
          lineHeight: {
            default: null,
            parseHTML: (el: HTMLElement) => {
              const raw = el.getAttribute('data-lh');
              return raw ? cleanLh(raw) : null;
            },
            renderHTML: (attrs: Record<string, unknown>) => {
              if (!attrs.lineHeight) return {};
              ensureLineHeight(String(attrs.lineHeight)); // exact values get their CSS rule here, no inline style needed
              return { 'data-lh': String(attrs.lineHeight) };
            },
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setParaFormat:
        (change) =>
        ({ state, tr, dispatch }) => {
          const { from, to } = state.selection;
          let changed = false;
          state.doc.nodesBetween(from, to, (node, pos, parent) => {
            if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return true;
            // table cells keep their own alignment; it is not stored per paragraph there
            if (parent && (parent.type.name === 'tableCell' || parent.type.name === 'tableHeader')) return false;
            const attrs = { ...node.attrs };
            if ('textAlign' in change) attrs.textAlign = change.textAlign ?? null;
            if ('lineHeight' in change) attrs.lineHeight = change.lineHeight ?? null;
            if (attrs.textAlign !== node.attrs.textAlign || attrs.lineHeight !== node.attrs.lineHeight) {
              tr.setNodeMarkup(pos, undefined, attrs);
              changed = true;
            }
            return false;
          });
          if (dispatch && changed) dispatch(tr);
          return true;
        },
    };
  },
});
