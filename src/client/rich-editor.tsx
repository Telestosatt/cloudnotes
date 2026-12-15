import { wordListsToHtml } from './paste-word';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { currentPlace, resolvePlace, type Place } from './reading-place';
import { HeadingFold, foldAll, foldClickHandler, foldSigs, type FoldSig } from './heading-fold';
import { CodeBlockFold } from './code-block';
import { Section, foldSections, sectionDepthAtSelection, sectionSigs } from './section';
import { audioClips, audioOfTranscript, insertTranscript, transcriptAfter } from './transcript';
import { TranscribeGuard } from './transcribe-guard';
import { UploadGuard } from './upload-guard';
import { AttachmentGuard } from './attachment-guard';
import { VoiceMark, beginVoiceMark, clearVoiceMark, putVoiceText } from './voice-mark';
import type { RewriteMode } from '../shared/rewrite';
import { RewriteMark, beginRewrite, endRewrite, putRewrite, rememberHighlight, rewriteSpot, type RewriteSpot, type RewriteTarget } from './rewrite-mark';
import { EditorContent, useEditor } from '@tiptap/react';
import type { Editor, JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import { DEFAULT_HL, hlFromStyle, isHlColor, type HlColor } from '../shared/highlight';
import TextStyle from '@tiptap/extension-text-style';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import { Fragment, Slice, Node as PMNodeClass } from '@tiptap/pm/model';
import { NodeSelection, Selection, TextSelection } from '@tiptap/pm/state';
import { mediaStore, remoteSize } from './media';
import { parseMediaUrl, pictureCache } from './picture-cache';

/** Size of a file shown from the cloud: from the saved copy of a picture when there is one (a blob: URL cannot be fetched under our security rules), else asked of the server. */
const remoteSizeOf = async (src: string, picture = false): Promise<number | null> => {
  const known = pictureCache.sizeOfUrl(src);
  if (known !== undefined) return known;
  // A picture shown in full is downloaded anyway: its size is learned from that download instead of a second request to the server.
  const m = picture ? parseMediaUrl(src) : null;
  if (m) {
    const n = await pictureCache.sizeWhenShown(m.id, m.file);
    if (n !== null) return n;
  }
  return remoteSize(src);
};
import { defaultCaption, formatBytes, isInline, mediaKind, uniqueMediaName } from '../shared/media';
import { openCrop } from './picture-crop';
import { parseInternalHref, type InternalTarget } from '../shared/links';
import { SlashMenu, LinkMenu, SelectionBar, type MenuPos, type SelBarAction, type SelBarState } from './editor-ui';
import {
  DEFAULT_FORMAT,
  detectLinkTrigger,
  detectSlash,
  filterSlash,
  linkCandidates,
  type FormatState,
  type LinkNote,
  type NoteRef,
  type SlashCommand,
} from './editing';
import { getBaseFont } from './settings';
import { FONT_SIZES, FS_MAX, FS_MIN, SHOWN_AS, type FontKey, type ParaAlign } from './markdown';
import { bookmarksOf, docToMarkdown, headingsOf, markdownToDoc, type BookmarkEntry, type PMNode } from './richtext';
import {
  Bookmark,
  Callout,
  CodeMark,
  EmptyPlaceholder,
  FontStyle,
  LinkMark,
  NoteLink,
  AudioClip,
  type AudioTranscribeHooks,
  MediaFile,
  PictureFile,
  type MediaFileOptions,
  TrailingParagraph,
  FindInNote,
  ParaFormat,
  setFind,
  stepFind,
  type FindOptions,
  type FindResult,
  RtTableCell,
  RtTableHeader,
  TableCellGuard,
} from './rt-extensions';
import { Embed } from './embed-node';
import type { EmbedHeight, EmbedWidth } from '../shared/embed';
import { getSettings, subscribeSettings } from './settings';

/** Above this many editor positions the Markdown is produced 300 ms after typing stops instead of on every key. */
const BIG_DOC = 120_000;

export interface DocHeading {
  level: number;
  text: string;
  /** Position of the heading in the list (unique key; also what jumpTo() takes). */
  line: number;
}

export interface RichState {
  format: FormatState;
  canUndo: boolean;
  canRedo: boolean;
  /** The caret is inside a table (the table tools apply). */
  inTable: boolean;
  /** The caret is inside a callout box: its type and title. */
  callout: { kind: string; title: string } | null;
  /** The caret is inside a checklist: how many items are ticked. */
  checklist: { done: number; total: number } | null;
  /** How many sections the caret is inside (0 = none): the Section button stops at the nesting limit. */
  sectionDepth: number;
  /** Position of the caret in the table of contents: the number of headings at or before it, minus one (-1 before the first). */
  section: number;
  /** Size of the selected text, or null when nothing is selected. */
  selection: { words: number; chars: number } | null;
  /** The Format Painter holds a copied look and waits for the words to paint. */
  painter: boolean;
  /** The Highlight button is armed (waiting for words to be selected): once, or kept on (double-click). */
  highlighter: 'off' | 'once' | 'sticky';
  /** The colour the Highlight button uses now (remembered on this device). */
  hlColor: HlColor;
}

export type TableOp = 'rowBefore' | 'rowAfter' | 'colBefore' | 'colAfter' | 'delRow' | 'delCol' | 'delTable';

export interface RichEditorHandle {
  focus: (where?: 'start' | 'end') => void;
  /** Writes out any Markdown that is still waiting for the typing pause (large notes only). */
  flush: () => void;
  hasPending: () => boolean;
  undo: () => void;
  redo: () => void;
  heading: (level: number) => void;
  family: (family: FontKey | 'sans') => void;
  size: (size: number) => void;
  bold: () => void;
  italic: () => void;
  underline: () => void;
  strike: () => void;
  /** Inline code (`like this`) for the selected words. */
  code: () => void;
  /** Turns the paragraph into a code block, or back. */
  codeBlock: () => void;
  /** Turns the paragraph into a quote, or back. */
  quote: () => void;
  /** The Highlight button. With words selected it highlights them (or removes the highlight); with none it waits for the next words. Pressed while armed it lets go. `sticky` (double-click) keeps it on. */
  highlight: (sticky?: boolean) => void;
  /** Picks the colour (null = none): applied to the selected words at once, and used by the Highlight button from now on. */
  highlightColor: (color: HlColor | null) => void;
  /** Word's "Clear formatting": text styling goes, links, headings and lists stay. */
  clearFormat: () => void;
  /** Format Painter: copies the look at the caret/selection, then paints it on the next words selected. Pressed again it lets go. `sticky` keeps it for several paintings. */
  formatPainter: (sticky?: boolean) => void;
  bulletList: () => void;
  orderedList: () => void;
  checklist: () => void;
  table: () => void;
  tableOp: (op: TableOp) => void;
  calloutKind: (kind: string) => void;
  calloutTitle: (title: string) => void;
  calloutRemove: () => void;
  checklistAll: (done: boolean) => void;
  checklistClearDone: () => void;
  callout: () => void;
  trigger: (chars: '>>>' | '/') => void;
  /** Stamps a new bookmark marker at the caret, with an already-allocated ID and the name the user gave it. */
  insertBookmark: (id: string, label: string) => void;
  /** Inserts `text` at the caret (replacing the selection, if any) as a hyperlink to `href`. */
  insertLink: (text: string, href: string) => void;
  /**
   * What a link popup opened now should start from: the selected words, and the link they are in (if any). With
   * the caret inside a link and nothing selected, the whole link is selected first, so it can be edited.
   */
  linkContext: () => { text: string; href: string | null };
  /** Links the selection (same words: formatting kept; changed words: replaced), like the floating bar does. */
  applyLink: (text: string, href: string) => void;
  /** Removes the link around the caret or selection. */
  removeLink: () => void;
  /** Puts files (already added to the media store) into the note at the caret, or at document position `at`. */
  insertMedia: (files: string[], at?: number, captions?: Record<string, string>) => void;
  /** Puts an embedded player (YouTube, a cloud's video page …) into the note at the caret. */
  insertEmbed: (src: string, height: EmbedHeight, caption: string, width?: EmbedWidth) => void;
  /** Gives attachments new file names (old -> new), after their captions decided them. */
  renameMedia: (map: ReadonlyMap<string, string>) => void;
  jumpTo: (index: number) => void;
  /** Folds (true) or unfolds (false) every heading section; view only. */
  foldAll: (on: boolean) => void;
  /** The headings that are folded now, for remembering. */
  getFolds: () => FoldSig[];
  /** Wraps the selection in a collapsible section, or inserts an empty one (and puts the caret in its title). */
  section: () => void;
  /** Closes (true) or opens (false) every collapsible section; view only. */
  foldSections: (on: boolean) => void;
  /** The sections that are closed now, for remembering. */
  getSections: () => FoldSig[];
  /** Puts a transcript below the voice note `file` (replacing the one already there). False when the note has no such voice note. The caret does not move. */
  insertTranscript: (file: string, paragraphs: string[]) => boolean;
  /** Voice typing: marks where the spoken text will go (the caret, or the selection it will replace). False when the caret is not in text. */
  beginVoiceTyping: () => boolean;
  /** Voice typing: puts the text in the marked place (one undo step). False when that place is gone (another note, Display mode). */
  putVoiceText: (text: string) => boolean;
  /** Voice typing: forgets the marked place. */
  endVoiceTyping: () => void;
  /** Tidy up / Summarize / Bullet points: marks the text to work on (the selection, `scope`, or the whole note) and returns it. Null when there is no text. */
  beginRewrite: (scope?: { from: number; to: number }) => RewriteTarget | null;
  /** Puts the result instead of the marked text, or below it. False when that could not be done. */
  putRewrite: (text: string, how: 'replace' | 'below') => boolean;
  endRewrite: () => void;
  /** The Tidy up button was just pressed: remember what is highlighted now. */
  rememberHighlight: () => void;
  rewriteSpot: () => RewriteSpot | null;
  /** True when the voice note `file` is in the note, and whether a transcript already follows it. */
  transcriptInfo: (file: string) => { present: boolean; hasTranscript: boolean };
  /** Goes to a place read earlier with the `onPlace` prop (see reading-place.ts), opening any fold on the way. */
  goToPlace: (place: Place) => void;
  /** The caret's current position in the document (for the navigation back-stack; meaningless once the doc changes shape). */
  getCursorPos: () => number;
  /** Puts the caret at a position earlier read with getCursorPos() and scrolls it into view. Clamped to the current doc size. */
  scrollToPos: (pos: number) => void;
  /** Highlights the terms (a phrase, or single words) everywhere in the note and goes to the first match (empty = clear). */
  find: (words: string[], opts?: FindOptions) => FindResult;
  findStep: (dir: 1 | -1) => FindResult;
  /** Aligns the paragraphs/headings of the selection ('left' clears it). */
  align: (align: ParaAlign) => void;
  /** Line spacing like Word (1, 1.15, 1.5, 2, 2.5, 3); 0 = default. */
  lineSpacing: (lh: number) => void;
  /** The note as HTML (used for the PDF export). */
  getHtml: () => string;
  /** Changes only a bookmark's display name; its id never changes, so nothing that links to it breaks. */
  renameBookmark: (id: string, label: string) => void;
  /** Removes a bookmark marker from the note entirely. */
  deleteBookmark: (id: string) => void;
  /** Puts the caret at a bookmark and scrolls it into view. Works even while the note is locked (Display mode). */
  goToBookmark: (id: string) => void;
}

interface Props {
  /** The note body (Markdown) to show. The editor is created once per mount: remount it with a new `key` to load another text. */
  initialMarkdown: string;
  editable: boolean;
  placeholder: string;
  /** Notes that the >>> picker may offer. */
  notes: NoteRef[];
  /** Notes the link picker's Notes tab offers (without this note). */
  linkNotes?: LinkNote[];
  /** The search index is still being read (the Other notes tab may be incomplete). */
  linkIndexing?: boolean;
  /** The note being edited (it is not offered in the >>> picker). */
  selfId?: string;
  resolveTitle: (id: string) => string | null;
  /** Where to play a media file from (see media.ts and api.mediaUrl). */
  mediaSrc?: (file: string) => string;
  /** Address that downloads a media file under its own name. */
  mediaDownloadSrc?: (file: string) => string;
  /** Files that were pasted or dropped into the editor (`at` = where they were dropped). */
  onFiles?: (files: File[], at?: number) => void;
  /** Asked before a recording is removed from the note (false cancels). */
  confirmRemoveMedia?: (file: string, caption: string) => boolean;
  /** The Transcribe button of voice notes. Without it the button is not offered. */
  transcribe?: AudioTranscribeHooks;
  /** An edit was refused because it would remove a file that a Save is uploading. */
  onRemoveBlocked?: () => void;
  /** Tidy up / Summarize / Bullet points was pressed on a Transcript section: `scope` is the text inside it. */
  onRewriteSection?: (scope: { from: number; to: number }, mode: RewriteMode) => void;
  /** Browser spell checking in the text (default on). */
  spellcheck?: boolean;
  /** Pictures as the full picture (default) or as a one-line chip. */
  imageView?: 'chip' | 'card';
  /** Where a picture's caption sits under the picture (unless the caption has its own choice). */
  captionAlign?: 'left' | 'center' | 'right';
  /** Folded headings remembered for this note (applied when the editor is created). */
  initialFolds?: FoldSig[];
  /** The folded headings changed (view only: never an edit). */
  onFoldsChange?: (folds: FoldSig[]) => void;
  /** Closed sections remembered for this note (applied when the editor is created). */
  initialSections?: FoldSig[];
  /** The closed sections changed (view only: never an edit). */
  onSectionsChange?: (sections: FoldSig[]) => void;
  /** Closed code blocks remembered for this note, and the callback when they change (view only). */
  initialCodes?: FoldSig[];
  onCodesChange?: (codes: FoldSig[]) => void;
  /** How many levels sections may be nested (Settings). */
  sectionMaxDepth?: number;
  /** Something the editor wants to tell you (a limit was reached …). */
  onNotice?: (message: string) => void;
  /** Where in the note you are reading, after you scroll or move the caret (and when you leave the note). */
  onPlace?: (place: Place) => void;
  /** The note list is complete (an ID that is not in it is a missing note). */
  indexReady?: boolean;
  onOpenNote: (id: string) => void;
  /** A link made with the Link tool that points inside the workspace (a note, a bookmark, or both) was followed. */
  onOpenLink?: (target: InternalTarget) => void;
  /** The selection bar's Bookmark button: the caret is already at the start of the selection; `label` is the selected words. */
  onBookmarkHere?: (label: string) => void;
  /** Called after every edit with the note.md text for the current content. */
  onDoc: (markdown: string, headings: DocHeading[], bookmarks: BookmarkEntry[]) => void;
  /** Called when the formatting under the caret (or undo availability) changes. */
  onState: (s: RichState) => void;
}

interface MenuState {
  kind: 'slash' | 'link';
  /** Document position where the `/` or `>>>` starts. */
  start: number;
  query: string;
  active: number;
  pos: MenuPos;
}

function menuPosition(ed: Editor, at: number): MenuPos {
  const c = ed.view.coordsAtPos(at);
  const width = 340;
  const height = 280;
  let top = c.bottom + 4;
  let left = c.left;
  if (top + height > window.innerHeight) top = Math.max(8, c.top - height - 4);
  if (left + width > window.innerWidth) left = Math.max(8, window.innerWidth - width - 8);
  return { top, left };
}

/** True when the caret sits anywhere inside a table (isActive('table') only matches when the table node itself is selected). */
function inTable(ed: Editor): boolean {
  const { $from } = ed.state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === 'table') return true;
  return false;
}

/** The innermost ancestor of the caret with this node type: [depth, node]. */
function ancestor(ed: Editor, type: string): [number, PMNodeClass] | null {
  const { $from } = ed.state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === type) return [d, $from.node(d)];
  return null;
}

function calloutAt(ed: Editor): RichState['callout'] {
  const a = ancestor(ed, 'callout');
  return a ? { kind: String(a[1].attrs.kind), title: String(a[1].attrs.title ?? '') } : null;
}

function checklistAt(ed: Editor): RichState['checklist'] {
  const a = ancestor(ed, 'taskList');
  if (!a) return null;
  let done = 0;
  let total = 0;
  a[1].descendants((n) => {
    if (n.type.name === 'taskItem') {
      total++;
      if (n.attrs.checked) done++;
    }
  });
  return { done, total };
}

function sectionAt(ed: Editor): number {
  let n = -1;
  ed.state.doc.nodesBetween(0, ed.state.selection.from, (node) => {
    if (node.type.name === 'heading') n++;
    return true;
  });
  return n;
}

function selectionAt(ed: Editor): RichState['selection'] {
  const { from, to, empty } = ed.state.selection;
  if (empty || to - from > 200000) return null;
  const text = ed.state.doc.textBetween(from, to, ' ', ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return { words: text.split(' ').length, chars: text.length };
}

function readState(ed: Editor, painter: PaintFmt | null = null, hlColor: HlColor = DEFAULT_HL): RichState {
  const ts = ed.getAttributes('textStyle') as { fontFamily?: FontKey | null; fontSize?: number | null };
  return {
    format: {
      ...DEFAULT_FORMAT,
      heading: ed.isActive('heading') ? Number(ed.getAttributes('heading').level) || 0 : 0,
      bold: ed.isActive('bold'),
      italic: ed.isActive('italic'),
      underline: ed.isActive('underline'),
      strike: ed.isActive('strike'),
      mark: ed.isActive('highlight'),
      code: ed.isActive('code'),
      codeBlock: ed.isActive('codeBlock'),
      quote: ed.isActive('blockquote'),
      bullet: ed.isActive('bulletList'),
      ordered: ed.isActive('orderedList'),
      family: ts.fontFamily ?? 'sans',
      size: ts.fontSize ?? 0,
      align: ((ed.getAttributes('paragraph').textAlign ?? ed.getAttributes('heading').textAlign) as ParaAlign | null) ?? 'left',
      lineHeight: Number(ed.getAttributes('paragraph').lineHeight ?? ed.getAttributes('heading').lineHeight ?? 0),
    },
    canUndo: ed.can().undo(),
    canRedo: ed.can().redo(),
    inTable: inTable(ed),
    callout: calloutAt(ed),
    checklist: checklistAt(ed),
    sectionDepth: sectionDepthAtSelection(ed),
    section: sectionAt(ed),
    selection: selectionAt(ed),
    painter: !!painter && !painter.only,
    highlighter: painter?.only ? (painter.sticky ? 'sticky' : 'once') : 'off',
    hlColor,
  };
}

/** Text styling that "Clear formatting" and the Format Painter replace (links, headings and lists are not touched). */
const clearText = (c: ReturnType<Editor['chain']>) => c.unsetBold().unsetItalic().unsetUnderline().unsetStrike().unsetHighlight().unsetCode();

/** The look the Format Painter carries: the marks and the font at the caret / start of the selection, and what it was copied from. */
interface PaintFmt {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  highlight: HlColor | null;
  /** Set when the Highlight button is armed: the only thing painted is this colour. */
  only?: HlColor;
  code: boolean;
  fontFamily: FontKey | null;
  fontSize: number | null;
  from: number;
  to: number;
  /** Stays on for more than one painting (double-click on the button) until Esc or the button is pressed again. */
  sticky: boolean;
}
function copyLook(ed: Editor, sticky: boolean): PaintFmt {
  const ts = ed.getAttributes('textStyle') as { fontFamily?: FontKey | null; fontSize?: number | null };
  const { from, to } = ed.state.selection;
  return {
    bold: ed.isActive('bold'),
    italic: ed.isActive('italic'),
    underline: ed.isActive('underline'),
    strike: ed.isActive('strike'),
    highlight: ed.isActive('highlight') ? (isHlColor(ed.getAttributes('highlight').color) ? ed.getAttributes('highlight').color : 'yellow') : null,
    code: ed.isActive('code'),
    fontFamily: ts.fontFamily ?? null,
    fontSize: ts.fontSize ?? null,
    from,
    to,
    sticky,
  };
}
function paintLook(ed: Editor, f: PaintFmt) {
  if (f.only) {
    ed.chain().focus().setHighlight({ color: f.only }).run();
    return;
  }
  let c = clearText(ed.chain().focus());
  if (f.code) c = c.setCode();
  else {
    if (f.bold) c = c.setBold();
    if (f.italic) c = c.setItalic();
    if (f.underline) c = c.setUnderline();
    if (f.strike) c = c.setStrike();
    if (f.highlight) c = c.setHighlight({ color: f.highlight });
  }
  c.setFontStyle({ fontFamily: f.fontFamily, fontSize: f.fontSize }).run();
}


/**
 * TipTap's own checklist item cancels `mousedown` on the checkbox, and ProseMirror swallows it too; Firefox then never toggles the box.
 * This version does not rely on the browser's own toggle: a click flips the checklist item in the document, and the box follows it.
 */
/** The colour a highlight keeps: saved in the note (see shared/highlight.ts) and drawn from theme variables through data-hl. */
const hlKeyFns = new WeakMap<Editor, (e: Editor) => void>();
const RtHighlight = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: 'yellow',
        parseHTML: (el: HTMLElement) => {
          const v = el.getAttribute('data-hl');
          return isHlColor(v) ? v : hlFromStyle(el.getAttribute('style') ?? '') ?? 'yellow';
        },
        renderHTML: (attrs: { color?: string }) => (attrs.color && attrs.color !== 'yellow' ? { 'data-hl': attrs.color } : {}),
      },
    };
  },
  addKeyboardShortcuts() {
    // Ctrl+Shift+H does what the Highlight button does (the remembered colour)
    return { 'Mod-Shift-h': () => { const fn = hlKeyFns.get(this.editor); if (!fn) return false; fn(this.editor); return true; } };
  },
});

const HL_KEY = 'cn-hl-color';
function readHlColor(): HlColor {
  try {
    const v = localStorage.getItem(HL_KEY);
    if (isHlColor(v)) return v;
  } catch {
    /* storage unavailable */
  }
  return DEFAULT_HL;
}
function saveHlColor(c: HlColor) {
  try {
    localStorage.setItem(HL_KEY, c);
  } catch {
    /* ignore */
  }
}

const RtTaskItem = TaskItem.extend({
  addNodeView() {
    return ({ node, HTMLAttributes, getPos, editor }) => {
      const li = document.createElement('li');
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      const content = document.createElement('div');
      label.contentEditable = 'false';
      checkbox.type = 'checkbox';
      const a11y = (n: PMNodeClass) => {
        checkbox.ariaLabel = `Task item checkbox for ${n.textContent || 'empty task item'}`;
      };
      a11y(node);
      checkbox.addEventListener('click', (ev) => {
        // Cancel the native toggle (browsers differ: Firefox may not toggle at all inside an editor) and flip the
        // note's own state instead. That happens a tick later, after the browser has finished undoing the click,
        // and update() below then makes the box follow the document.
        ev.preventDefault();
        if (!editor.isEditable) return;
        setTimeout(() => {
          const pos = typeof getPos === 'function' ? getPos() : undefined;
          if (typeof pos !== 'number') return;
          // Pressing the box moved focus onto it; hand focus back to the editor without letting the browser scroll
          // to the caret, so the selection (and the floating bar attached to it) stays exactly where it was.
          editor.view.dom.focus({ preventScroll: true });
          editor
            .chain()
            .command(({ tr }) => {
              const cur = tr.doc.nodeAt(pos);
              if (!cur) return false;
              tr.setNodeMarkup(pos, undefined, { ...cur.attrs, checked: !cur.attrs.checked });
              return true;
            })
            .run();
        }, 0);
      });
      Object.entries(this.options.HTMLAttributes).forEach(([k, v]) => li.setAttribute(k, v as string));
      Object.entries(HTMLAttributes).forEach(([k, v]) => li.setAttribute(k, v as string));
      li.dataset.checked = String(node.attrs.checked);
      checkbox.checked = !!node.attrs.checked;
      label.append(checkbox, document.createElement('span'));
      li.append(label, content);
      return {
        dom: li,
        contentDOM: content,
        stopEvent: (e: Event) => label.contains(e.target as Node),
        update: (u) => {
          if (u.type !== node.type) return false;
          li.dataset.checked = String(u.attrs.checked);
          checkbox.checked = !!u.attrs.checked;
          a11y(u);
          return true;
        },
      };
    };
  },
});

/** Size to move to when the selection bar's A+ / A- is pressed (0 = the note's default size, taken as 16). */
function stepFontSize(current: number, dir: 1 | -1): number {
  const cur = current > 0 ? current : 16;
  if (dir > 0) {
    const next = FONT_SIZES.find((f) => f > cur);
    return next ?? Math.min(FS_MAX, cur + 4);
  }
  const prev = [...FONT_SIZES].reverse().find((f) => f < cur);
  return prev ?? Math.max(FS_MIN, cur - 2);
}

const BAR_HEIGHT = 40;
const BAR_WIDTH = 560;

/** Where the selection bar goes and what it shows, or null when there is no text selection to act on. */
function readSelBar(ed: Editor): SelBarState | null {
  const sel = ed.state.selection;
  if (!ed.isEditable || !(sel instanceof TextSelection) || sel.empty) return null;
  if (sel.$from.parent.type.name === 'codeBlock') return null;
  let a: { top: number; bottom: number; left: number };
  let b: { top: number; bottom: number; left: number };
  try {
    a = ed.view.coordsAtPos(sel.from);
    b = ed.view.coordsAtPos(sel.to);
  } catch {
    return null; // no layout to measure (not shown on screen)
  }
  let top = Math.min(a.top, b.top) - BAR_HEIGHT - 8;
  if (top < 8) top = Math.max(a.bottom, b.bottom) + 8;
  const left = Math.max(8, Math.min(Math.min(a.left, b.left), window.innerWidth - BAR_WIDTH - 8));
  const href = ed.isActive('link') ? String(ed.getAttributes('link').href ?? '') || null : null;
  return {
    top,
    left,
    from: sel.from,
    to: sel.to,
    text: ed.state.doc.textBetween(sel.from, sel.to, ' ', ' ').replace(/\s+/g, ' ').trim().slice(0, 200),
    bold: ed.isActive('bold'),
    italic: ed.isActive('italic'),
    underline: ed.isActive('underline'),
    strike: ed.isActive('strike'),
    highlight: ed.isActive('highlight'),
    code: ed.isActive('code'),
    bullet: ed.isActive('bulletList'),
    ordered: ed.isActive('orderedList'),
    task: ed.isActive('taskList'),
    href,
  };
}

export const RichEditor = forwardRef<RichEditorHandle, Props>(function RichEditor(props, ref) {
  const propsRef = useRef(props);
  propsRef.current = props;
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const editorRef = useRef<Editor | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef(false);
  const lastState = useRef('');
  const [selBar, setSelBar] = useState<SelBarState | null>(null);
  const dragging = useRef(false);

  const emit = useCallback((ed: Editor) => {
    pending.current = false;
    const json = ed.getJSON() as PMNode;
    const heads = headingsOf(json).map((h, i) => ({ ...h, line: i }));
    propsRef.current.onDoc(docToMarkdown(json), heads, bookmarksOf(json));
  }, []);

  const schedule = useCallback(
    (ed: Editor) => {
      window.clearTimeout(timer.current);
      if (ed.state.doc.content.size > BIG_DOC) {
        pending.current = true;
        timer.current = window.setTimeout(() => emit(ed), 300);
      } else {
        emit(ed);
      }
    },
    [emit],
  );

  const painter = useRef<PaintFmt | null>(null);
  const hlNow = useRef<HlColor>(readHlColor());
  const [hlColorSt, setHlColorSt] = useState<HlColor>(hlNow.current);
  const reportState = useCallback((ed: Editor) => {
    const s = readState(ed, painter.current, hlNow.current);
    const key = JSON.stringify(s);
    if (key !== lastState.current) {
      lastState.current = key;
      propsRef.current.onState(s);
    }
  }, []);

  // The floating bar is offered once per selection. Using anything else instead (a toolbar button or dropdown, the
  // toolbar's Link popup, the Bookmark Manager, the title…) dismisses it for that selection: the words were
  // selected for that other purpose. Selecting other words, or changing the selection, offers it again. Using the
  // bar itself (its own link popup) keeps it, and so does switching to another window and back.
  const [dismissed, setDismissed] = useState<{ from: number; to: number } | null>(null);
  const dismissBar = useCallback(() => {
    const s = editorRef.current?.state.selection;
    if (s && !s.empty) setDismissed({ from: s.from, to: s.to });
  }, []);

  /** Shows the floating bar over a text selection (not while the mouse is still dragging it, nor on touch screens). */
  const refreshBar = useCallback((ed: Editor) => {
    const next = dragging.current || window.matchMedia?.('(pointer: coarse)').matches ? null : readSelBar(ed);
    // a different (or no) selection: whatever was dismissed is not this one
    setDismissed((d) => (d && next && d.from === next.from && d.to === next.to ? d : null));
    setSelBar((cur) => {
      if (!next || !cur) return next;
      return JSON.stringify(cur) === JSON.stringify(next) ? cur : next;
    });
  }, []);

  /** Opens, updates or closes the slash menu and the >>> picker for the caret position. */
  const refreshMenus = useCallback((ed: Editor) => {
    const close = () => {
      if (menuRef.current) setMenu(null);
    };
    if (!ed.isEditable || !ed.isFocused) return close();
    const sel = ed.state.selection;
    if (!sel.empty) return close();
    const $from = sel.$from;
    if (!$from.parent.isTextblock || $from.parent.type.name === 'codeBlock') return close();
    const text = ed.state.doc.textBetween($from.start(), $from.pos, '\n', '\n');
    const caret = text.length;
    const base = $from.start();
    const p = propsRef.current;

    const sl = detectSlash(text, caret);
    if (sl && filterSlash(sl.query).length > 0) {
      const prev = menuRef.current;
      if (prev && prev.kind === 'slash' && prev.start === base + sl.start && prev.query === sl.query) return;
      setMenu({ kind: 'slash', start: base + sl.start, query: sl.query, active: 0, pos: menuPosition(ed, base + sl.start) });
      return;
    }
    const lk = detectLinkTrigger(text, caret);
    if (lk && linkCandidates(lk.query, p.notes, p.selfId).length > 0) {
      const prev = menuRef.current;
      if (prev && prev.kind === 'link' && prev.start === base + lk.start && prev.query === lk.query) return;
      setMenu({ kind: 'link', start: base + lk.start, query: lk.query, active: 0, pos: menuPosition(ed, base + lk.start) });
      return;
    }
    close();
  }, []);

  const pickSlash = useCallback((cmd: SlashCommand) => {
    const ed = editorRef.current;
    const m = menuRef.current;
    if (!ed || !m || m.kind !== 'slash' || !ed.isEditable) return;
    const chain = ed.chain().focus().deleteRange({ from: m.start, to: ed.state.selection.from });
    switch (cmd.id) {
      case 'h1':
      case 'h2':
      case 'h3':
        chain.setHeading({ level: Number(cmd.id[1]) as 1 | 2 | 3 }).run();
        break;
      case 'checklist':
        chain.toggleTaskList().run();
        break;
      case 'bullets':
        chain.toggleBulletList().run();
        break;
      case 'numbers':
        chain.toggleOrderedList().run();
        break;
      case 'table':
        chain.insertTable({ rows: 2, cols: 3, withHeaderRow: true }).run();
        break;
      case 'callout':
        chain.setCallout('note').run();
        break;
      case 'section':
        chain.insertSection().run();
        break;
      case 'quote':
        chain.toggleBlockquote().run();
        break;
      case 'code':
        chain.toggleCodeBlock().run();
        break;
      case 'divider':
        chain.setHorizontalRule().run();
        break;
      default:
        chain.run();
    }
    setMenu(null);
  }, []);

  const pickLink = useCallback((n: NoteRef) => {
    const ed = editorRef.current;
    const m = menuRef.current;
    if (!ed || !m || m.kind !== 'link' || !ed.isEditable) return;
    ed.chain().focus().deleteRange({ from: m.start, to: ed.state.selection.from }).insertNoteLink(n.id).run();
    setMenu(null);
  }, []);

  // What a picture or other attachment needs from the app (shared by MediaFile and PictureFile)
  const mediaOptions = (): MediaFileOptions => ({
    src: (file) => propsRef.current.mediaSrc?.(file) ?? '',
    downloadSrc: (file) => propsRef.current.mediaDownloadSrc?.(file) ?? propsRef.current.mediaSrc?.(file) ?? '',
    crop: async (file) => {
      const blob = mediaStore.blobFor(file);
      const url = mediaStore.urlFor(file);
      if (!blob || !url || !mediaStore.isPending(file)) return null; // only a picture that is not saved yet can be cut
      const out = await openCrop(url, blob.type);
      if (!out) return null;
      const taken = new Set<string>();
      editorRef.current?.state.doc.descendants((n) => {
        if (n.type.name === 'pictureFile' || n.type.name === 'mediaFile') taken.add(String(n.attrs.file));
        return true;
      });
      const stem = file.replace(/\.[^.]*$/, '').replace(/ cropped( \(\d+\))?$/, '');
      const name = uniqueMediaName(`${stem} cropped${out.ext}`, taken);
      mediaStore.add(name, out.blob);
      return name;
    },
    isPending: (file) => mediaStore.isPending(file),
    isHeld: (file) => mediaStore.isHeld(file),
    isRenamable: (file) => mediaStore.isRenamable(file),
    isEditable: () => editorRef.current?.isEditable ?? true,
    confirmRemove: (file, caption) => propsRef.current.confirmRemoveMedia?.(file, caption) ?? true,
    size: async (file) =>
      mediaStore.localSize(file) ??
      (mediaStore.urlFor(file) ? null : remoteSizeOf(propsRef.current.mediaSrc?.(file) ?? '', mediaKind(file) === 'image' && (propsRef.current.imageView ?? 'chip') === 'card')),
    subscribe: (fn) => mediaStore.subscribe(fn),
    kindOf: mediaKind,
    isInline,
    fmtBytes: formatBytes,
    imageMode: () => propsRef.current.imageView ?? 'chip',
    captionAlign: () => propsRef.current.captionAlign ?? 'center',
  });

  const editor = useEditor(
    {
      // TipTap's own <style> element is blocked by the page's security policy; the same rules are in styles/15-print-and-pdf.css
      injectCSS: false,
      extensions: [
        StarterKit.configure({ code: false, codeBlock: false, heading: { levels: [1, 2, 3, 4, 5, 6] } }),
        CodeMark,
        CodeBlockFold.configure({ initial: () => propsRef.current.initialCodes ?? [], onChange: (c) => propsRef.current.onCodesChange?.(c) }),
        Underline,
        RtHighlight,
        TextStyle.extend({
          // font family/size are stored as data attributes (see FontStyle), so a span with only those is also a text style
          parseHTML() {
            return [{ tag: 'span', getAttrs: (el) => ((el as HTMLElement).hasAttribute('style') || (el as HTMLElement).hasAttribute('data-ff') || (el as HTMLElement).hasAttribute('data-fs') ? {} : false) }];
          },
        }),
        FontStyle,
        LinkMark,
        TaskList,
        RtTaskItem.configure({ nested: true }),
        Table.configure({ resizable: false, HTMLAttributes: { class: 'rt-table' } }),
        TableRow,
        RtTableHeader,
        RtTableCell,
        TableCellGuard,
        FindInNote,
        HeadingFold.configure({ initial: () => propsRef.current.initialFolds ?? [], onChange: (f) => propsRef.current.onFoldsChange?.(f) }),
        ParaFormat,
        Callout,
        Section.configure({
          maxDepth: () => propsRef.current.sectionMaxDepth ?? 5,
          notify: (m) => propsRef.current.onNotice?.(m),
          initial: () => propsRef.current.initialSections ?? [],
          onChange: (c) => propsRef.current.onSectionsChange?.(c),
          confirm: (m) => window.confirm(m),
          onRewrite: (pos, mode) => {
            const node = editorRef.current?.state.doc.nodeAt(pos);
            if (node) propsRef.current.onRewriteSection?.({ from: pos + 2, to: pos + node.nodeSize - 2 }, mode);
          },
          onTranscribeAgain: (pos) => {
            const ed = editorRef.current;
            const node = ed?.state.doc.nodeAt(pos);
            if (!ed || !node) return;
            const clip = audioOfTranscript(ed.state.doc, pos, String(node.attrs.title ?? ''));
            if (!clip) {
              propsRef.current.onNotice?.('The voice note of this transcript is not in the note any more.');
              return;
            }
            const caption = String(ed.state.doc.nodeAt(clip.pos)?.attrs.caption ?? '');
            propsRef.current.transcribe?.open(clip.file, caption, 0);
          },
        }),
        NoteLink.configure({
          resolve: (id) => propsRef.current.resolveTitle(id),
          onOpen: (id) => propsRef.current.onOpenNote(id),
          isEditable: () => editorRef.current?.isEditable ?? true,
          indexReady: () => !!propsRef.current.indexReady,
        }),
        Bookmark,
        TrailingParagraph,
        AudioClip.configure({
          src: (file) => propsRef.current.mediaSrc?.(file) ?? '',
          isPending: (file) => mediaStore.isPending(file),
          isHeld: (file) => mediaStore.isHeld(file),
          isRenamable: (file) => mediaStore.isRenamable(file),
          isEditable: () => editorRef.current?.isEditable ?? true,
          confirmRemove: (file, caption) => propsRef.current.confirmRemoveMedia?.(file, caption) ?? true,
          subscribe: (fn) => mediaStore.subscribe(fn),
          downloadSrc: (file) => propsRef.current.mediaDownloadSrc?.(file) ?? propsRef.current.mediaSrc?.(file) ?? '',
          size: async (file) => mediaStore.localSize(file) ?? (mediaStore.urlFor(file) ? null : remoteSizeOf(propsRef.current.mediaSrc?.(file) ?? '')),
          fmtBytes: formatBytes,
          transcribe: {
            view: (file) => propsRef.current.transcribe?.view(file) ?? null,
            open: (file, caption, seconds) => propsRef.current.transcribe?.open(file, caption, seconds),
            cancel: (file) => propsRef.current.transcribe?.cancel(file),
            addReady: (file) => propsRef.current.transcribe?.addReady(file),
            dismiss: (file) => propsRef.current.transcribe?.dismiss(file),
            running: () => propsRef.current.transcribe?.running() ?? [],
            subscribe: (fn) => propsRef.current.transcribe?.subscribe(fn) ?? (() => undefined),
          },
        }),
        VoiceMark,
        RewriteMark,
        UploadGuard.configure({
          held: () => mediaStore.heldFiles(),
          blocked: () => propsRef.current.onRemoveBlocked?.(),
        }),
        AttachmentGuard.configure({
          isEditable: () => editorRef.current?.isEditable ?? true,
          isPending: (file) => mediaStore.isPending(file),
          skip: (file) => mediaStore.isHeld(file) || (propsRef.current.transcribe?.running() ?? []).includes(file),
          isHeld: (file) => mediaStore.isHeld(file),
          confirmRemove: (file, caption) => propsRef.current.confirmRemoveMedia?.(file, caption) ?? true,
        }),
        TranscribeGuard.configure({
          running: () => propsRef.current.transcribe?.running() ?? [],
          stop: (file) => propsRef.current.transcribe?.cancel(file),
        }),
        MediaFile.configure(mediaOptions()),
        PictureFile.configure(mediaOptions()),
        Embed.configure({
          isEditable: () => editorRef.current?.isEditable ?? true,
          // repaints on Edit/Display (mediaStore.repaint) and when the allowed sites change
          subscribe: (fn) => {
            const a = mediaStore.subscribe(fn);
            const b = subscribeSettings(fn);
            return () => {
              a();
              b();
            };
          },
          sites: () => getSettings().embedSites,
        }),
        EmptyPlaceholder.configure({ text: props.placeholder }),
      ],
      content: markdownToDoc(props.initialMarkdown) as JSONContent,
      editable: props.editable,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: {
          class: 'rt-content',
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': 'Note content',
          spellcheck: props.spellcheck === false ? 'false' : 'true',
        },
        handleKeyDown: (_view, event) => {
          const m = menuRef.current;
          if (!m || event.isComposing) return false;
          const p = propsRef.current;
          const items = m.kind === 'slash' ? filterSlash(m.query) : linkCandidates(m.query, p.notes, p.selfId);
          const n = items.length;
          if (n === 0) return false;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setMenu({ ...m, active: (m.active + (event.key === 'ArrowDown' ? 1 : -1) + n) % n });
            return true;
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault();
            const item = items[Math.min(m.active, n - 1)];
            if (m.kind === 'slash') pickSlash(item as SlashCommand);
            else pickLink(item as NoteRef);
            return true;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setMenu(null);
            return true;
          }
          return false;
        },
        // Word lists arrive as plain paragraphs with a marker: make them a real list (any other paste is left alone)
        transformPastedHTML: wordListsToHtml,
        // Files from the clipboard (screenshots, copied files) and dragged-in files become attachments.
        handlePaste: (_view, event) => {
          const cd = event.clipboardData;
          if (!cd || cd.files.length === 0 || !editorRef.current?.isEditable) return false;
          if (cd.getData('text/plain').trim()) return false; // copied text (even with a picture alongside) pastes as text
          event.preventDefault();
          propsRef.current.onFiles?.(Array.from(cd.files));
          return true;
        },
        handleDrop: (view, event) => {
          const dt = (event as DragEvent).dataTransfer;
          if (!dt || dt.files.length === 0 || !editorRef.current?.isEditable) return false;
          event.preventDefault();
          const at = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY })?.pos;
          propsRef.current.onFiles?.(Array.from(dt.files), at);
          return true;
        },
        handleDOMEvents: {
          blur: () => {
            setMenu(null);
            return false;
          },
          mousedown: () => {
            dragging.current = true; // the bar waits for the mouse button to come up
            return false;
          },
          click: (view, event) => {
            const a = (event.target as HTMLElement | null)?.closest?.('a[href]');
            if (a && (event.ctrlKey || event.metaKey || !view.editable)) {
              event.preventDefault();
              const href = a.getAttribute('href') ?? '';
              const inside = parseInternalHref(href);
              if (inside) propsRef.current.onOpenLink?.(inside);
              else window.open(href, '_blank', 'noopener,noreferrer');
              return true;
            }
            return false;
          },
        },
        // Pasting plain text that is Markdown (from another note, a README …) pastes it formatted.
        clipboardTextParser: (text, _context, plain, view) => {
          try {
            if (plain) throw new Error('plain paste');
            const doc = PMNodeClass.fromJSON(view.state.schema, markdownToDoc(text));
            doc.check();
            if (doc.childCount === 1 && doc.firstChild?.type.name === 'paragraph') {
              return new Slice(doc.firstChild.content, 0, 0);
            }
            return new Slice(Fragment.from(doc.content), 0, 0);
          } catch {
            const lines = text.split(/\r?\n/);
            const schema = view.state.schema;
            const nodes = lines.map((l) => schema.nodes.paragraph.create(null, l ? schema.text(l) : undefined));
            return new Slice(Fragment.from(nodes), 0, 0);
          }
        },
      },
      onUpdate: ({ editor: ed }) => schedule(ed),
      onTransaction: ({ editor: ed }) => {
        reportState(ed);
        refreshMenus(ed);
        refreshBar(ed);
      },
    },
    [],
  );
  editorRef.current = editor;

  // Format Painter: the copied look goes onto the next words selected: when the mouse or finger is lifted, or (a selection made
  // with handles or the keyboard) once the selection has stayed the same for a moment. Esc lets go.
  useEffect(() => {
    let down = false;
    let wait = 0;
    let settle = 0;
    const apply = () => {
      const e = editorRef.current;
      const f = painter.current;
      if (!e || !f || !e.isEditable) return;
      const sel = e.state.selection;
      if (sel.empty || !(sel instanceof TextSelection) || (sel.from === f.from && sel.to === f.to)) return;
      paintLook(e, f);
      if (!f.sticky) painter.current = null;
      else painter.current = { ...f, from: sel.from, to: sel.to };
      reportState(e);
    };
    const inEditor = (t: EventTarget | null) => t instanceof Element && !!t.closest('.ProseMirror');
    const onDown = (ev: PointerEvent) => {
      if (painter.current && inEditor(ev.target)) down = true;
    };
    const onUp = () => {
      if (!down) return;
      down = false;
      window.clearTimeout(wait);
      wait = window.setTimeout(apply, 30); // the selection settles right after the button comes up (a later selectionchange must not cancel this)
    };
    const onSel = () => {
      if (!painter.current || down) return;
      window.clearTimeout(settle);
      settle = window.setTimeout(apply, 450);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && painter.current) {
        painter.current = null;
        const e = editorRef.current;
        if (e) reportState(e);
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    document.addEventListener('selectionchange', onSel);
    document.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(wait);
      window.clearTimeout(settle);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
      document.removeEventListener('selectionchange', onSel);
      document.removeEventListener('keydown', onKey);
    };
  }, [reportState]);

  // remember where in the note you are reading (only after you really scrolled or moved the caret here)
  useEffect(() => {
    if (!editor) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: Place | null = null;
    let dirty = false;
    const flush = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (dirty && last) propsRef.current.onPlace?.(last);
      dirty = false;
    };
    const born = Date.now();
    const note = () => {
      if (Date.now() - born < 300) return; // the page settling after the note opened is not you reading
      const p = currentPlace(editor);
      if (!p) return;
      last = p;
      dirty = true;
      if (!timer) timer = setTimeout(flush, 600);
    };
    // (the editor's element may not be in the page yet here, so listen on the page and pick out the note's scroll area)
    const onScroll = (ev: Event) => {
      const t = ev.target as Element | null;
      if (t?.classList?.contains('editor-scroll') && t.contains(editor.view.dom)) note();
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    editor.on('selectionUpdate', note);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('scroll', onScroll, true);
      editor.off('selectionUpdate', note);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [editor]);

  // the ▾ / ▸ buttons beside headings
  useEffect(() => (editor ? foldClickHandler(editor) : undefined), [editor]);

  // Read-only while a note is locked or loading. (false = do not announce this as a content change)
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(props.editable, false);
    mediaStore.repaint(); // attachments show or hide their caption box and remove button
    if (!props.editable) setMenu(null);
    refreshBar(editor);
  }, [editor, props.editable, refreshBar]);

  // Pictures switch between chip and full picture without rebuilding the editor.
  useEffect(() => {
    mediaStore.repaint();
  }, [props.imageView, props.captionAlign]);

  // The spell-check preference applies without rebuilding the editor.
  useEffect(() => {
    editor?.view.dom.setAttribute('spellcheck', props.spellcheck === false ? 'false' : 'true');
  }, [editor, props.spellcheck]);

  // The selection bar appears once the mouse button is released, and follows the text when the page scrolls or resizes.
  useEffect(() => {
    if (!editor) return;
    const up = () => {
      if (!dragging.current) return;
      dragging.current = false;
      refreshBar(editor);
    };
    const move = () => refreshBar(editor);
    window.addEventListener('mouseup', up);
    window.addEventListener('scroll', move, true);
    window.addEventListener('resize', move);
    // The text can move without a transaction or a scroll: a ribbon (checklist, table tools) appearing above the note
    // pushes it down, a list changing shape resizes it. Re-measure whenever the editor or its scroll area changes size.
    let raf = 0;
    const settle = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => refreshBar(editor));
    };
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(settle);
    ro?.observe(editor.view.dom);
    const area = editor.view.dom.closest('.editor-scroll');
    if (area) ro?.observe(area);
    return () => {
      ro?.disconnect();
      cancelAnimationFrame(raf);
      window.removeEventListener('mouseup', up);
      window.removeEventListener('scroll', move, true);
      window.removeEventListener('resize', move);
    };
  }, [editor, refreshBar]);

  // The Highlight button and the colour dropdown. The colour is remembered on this device (key cn-hl-color).
  const highlightButton = (e: Editor, dblclick = false) => {
    const col = hlNow.current;
    const sel = e.state.selection;
    if (dblclick) {
      // The two clicks before a double-click ended with the words un-highlighted again: put the colour back, and keep the button on.
      if (!sel.empty && !e.isActive('highlight')) e.chain().focus().setHighlight({ color: col }).run();
      painter.current = { ...copyLook(e, true), only: col, from: sel.from, to: sel.to };
      reportState(e);
      return;
    }
    if (painter.current?.only) {
      painter.current = null; // armed: pressing it again lets go
    } else if (!sel.empty) {
      if (e.isActive('highlight')) e.chain().focus().unsetHighlight().run();
      else e.chain().focus().setHighlight({ color: col }).run();
    } else {
      painter.current = { ...copyLook(e, false), only: col };
    }
    reportState(e);
  };
  const highlightPick = (e: Editor, color: HlColor | null) => {
    const sel = e.state.selection;
    if (color) {
      hlNow.current = color;
      setHlColorSt(color);
      saveHlColor(color);
    }
    if (!sel.empty) {
      if (color) e.chain().focus().setHighlight({ color }).run();
      else e.chain().focus().unsetHighlight().run();
      if (painter.current?.only && color) painter.current = { ...painter.current, only: color, from: sel.from, to: sel.to };
    } else if (painter.current?.only) {
      painter.current = color ? { ...painter.current, only: color } : null;
    }
    reportState(e);
  };
  useEffect(() => {
    if (!editor) return;
    hlKeyFns.set(editor, highlightButton);
    return () => {
      hlKeyFns.delete(editor);
    };
  });

  const barAction = useCallback((a: SelBarAction) => {
    const ed = editorRef.current;
    if (!ed || !ed.isEditable) return;
    const c = ed.chain().focus();
    switch (a) {
      case 'bold': c.toggleBold().run(); break;
      case 'italic': c.toggleItalic().run(); break;
      case 'underline': c.toggleUnderline().run(); break;
      case 'strike': c.toggleStrike().run(); break;
      case 'highlight': highlightButton(ed); break;
      case 'code': c.toggleCode().run(); break;
      case 'bullet': c.toggleBulletList().run(); break;
      case 'ordered': c.toggleOrderedList().run(); break;
      case 'task': c.toggleTaskList().run(); break;
      case 'grow':
      case 'shrink': {
        const size = Number(ed.getAttributes('textStyle').fontSize ?? 0);
        c.setFontStyle({ fontSize: stepFontSize(size, a === 'grow' ? 1 : -1) }).run();
        break;
      }
      case 'clear':
        // Word's "clear formatting": text styling goes, links stay.
        clearText(c).setFontStyle({ fontFamily: null, fontSize: null }).run();
        break;
      case 'bookmark': {
        const { from, to } = ed.state.selection;
        const label = ed.state.doc.textBetween(from, to, ' ', ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
        c.setTextSelection(from).run(); // the marker goes where the selection starts; the words stay
        if (label) propsRef.current.onBookmarkHere?.(label);
        break;
      }
      case 'cut':
        document.execCommand('cut');
        break;
      case 'copy':
        document.execCommand('copy');
        break;
    }
  }, []);

  const applyLink = useCallback((text: string, href: string) => {
    const ed = editorRef.current;
    if (!ed || !ed.isEditable) return;
    const { from, to } = ed.state.selection;
    const same = ed.state.doc.textBetween(from, to, ' ', ' ').replace(/\s+/g, ' ').trim() === text;
    // Unchanged words keep their formatting; edited words are replaced by new linked text.
    if (same) ed.chain().focus().setTextSelection({ from, to }).setMark('link', { href }).run();
    else ed.chain().focus().setTextSelection({ from, to }).insertLink(text, href).run();
  }, []);

  const removeLink = useCallback(() => {
    editorRef.current?.chain().focus().extendMarkRange('link').unsetMark('link').run();
  }, []);

  // (the floating bar's dismissal, declared above): anything used other than the note and the bar dismisses it
  useEffect(() => {
    if (!editor) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || t.closest('.sel-bar') || t.closest('.ProseMirror')) return;
      if (t === editor.view.dom.closest('.editor-scroll')) return; // its scrollbar: just scrolling
      dismissBar();
    };
    const onBlur = ({ event }: { event: FocusEvent }) => {
      const to = event.relatedTarget as Element | null;
      if (to?.closest?.('.sel-bar')) return; // into the bar (its link popup)
      // focus to nothing: another window or app (not a dismissal), or a click on empty page (dismissed above)
      if (to) dismissBar();
    };
    document.addEventListener('pointerdown', onDown, true);
    editor.on('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      editor.off('blur', onBlur);
    };
  }, [editor, dismissBar]);

  // Chips show note titles; refresh them when the list of known notes changes.
  useEffect(() => {
    editor?.storage.noteLink.refresh();
  }, [editor, props.notes, props.indexReady]);

  // Tell the page about the freshly loaded content once (its table of contents), and the starting toolbar state.
  useEffect(() => {
    if (!editor) return;
    reportState(editor);
    emit(editor);
  }, [editor, reportState, emit]);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    [],
  );

  useImperativeHandle(
    ref,
    (): RichEditorHandle => {
      const ed = () => editorRef.current;
      const run = (fn: (e: Editor) => void) => {
        const e = ed();
        if (e && e.isEditable) fn(e);
      };
      return {
        focus: (where) => {
          const e = ed();
          if (!e) return;
          if (where === 'start') e.chain().focus('start').run();
          else if (where === 'end') e.chain().focus('end').run();
          else e.commands.focus();
        },
        flush: () => {
          const e = ed();
          if (e && pending.current) {
            window.clearTimeout(timer.current);
            emit(e);
          }
        },
        hasPending: () => pending.current,
        insertTranscript: (file, paragraphs) => {
          const e = ed();
          return !!e && insertTranscript(e, file, paragraphs) !== null;
        },
        beginVoiceTyping: () => {
          const e = ed();
          return !!e && beginVoiceMark(e);
        },
        putVoiceText: (text) => {
          const e = ed();
          return !!e && putVoiceText(e, text);
        },
        endVoiceTyping: () => {
          const e = ed();
          if (e) clearVoiceMark(e);
        },
        beginRewrite: (scope) => {
          const e = ed();
          return e ? beginRewrite(e, scope) : null;
        },
        putRewrite: (text, how) => {
          const e = ed();
          return !!e && putRewrite(e, text, how);
        },
        endRewrite: () => {
          const e = ed();
          if (e) endRewrite(e);
        },
        rememberHighlight: () => {
          const e = ed();
          if (e) rememberHighlight(e);
        },
        rewriteSpot: () => {
          const e = ed();
          return e ? rewriteSpot(e) : null;
        },
        transcriptInfo: (file) => {
          const e = ed();
          const clip = e ? audioClips(e.state.doc).find((c) => c.file === file) : undefined;
          return { present: !!clip, hasTranscript: !!(e && clip && transcriptAfter(e.state.doc, clip)) };
        },
        undo: () => run((e) => e.chain().focus().undo().run()),
        redo: () => run((e) => e.chain().focus().redo().run()),
        heading: (level) =>
          run((e) => {
            if (level >= 1 && level <= 6) e.chain().focus().setHeading({ level: level as 1 | 2 | 3 | 4 | 5 | 6 }).run();
            else e.chain().focus().setParagraph().run();
          }),
        family: (family) => run((e) => e.chain().focus().setFontStyle({ fontFamily: family === 'sans' || SHOWN_AS[family] === getBaseFont() ? null : family }).run()),
        size: (size) => run((e) => e.chain().focus().setFontStyle({ fontSize: size > 0 ? size : null }).run()),
        bold: () => run((e) => e.chain().focus().toggleBold().run()),
        italic: () => run((e) => e.chain().focus().toggleItalic().run()),
        underline: () => run((e) => e.chain().focus().toggleUnderline().run()),
        strike: () => run((e) => e.chain().focus().toggleStrike().run()),
        code: () => run((e) => e.chain().focus().toggleCode().run()),
        codeBlock: () => run((e) => e.chain().focus().toggleCodeBlock().run()),
        quote: () => run((e) => e.chain().focus().toggleBlockquote().run()),
        highlight: (sticky = false) => run((e) => highlightButton(e, sticky)),
        highlightColor: (color) => run((e) => highlightPick(e, color)),
        clearFormat: () => run((e) => clearText(e.chain().focus()).setFontStyle({ fontFamily: null, fontSize: null }).run()),
        formatPainter: (sticky = false) =>
          run((e) => {
            painter.current = painter.current && !sticky ? null : copyLook(e, sticky);
            reportState(e);
          }),
        bulletList: () => run((e) => e.chain().focus().toggleBulletList().run()),
        orderedList: () => run((e) => e.chain().focus().toggleOrderedList().run()),
        checklist: () => run((e) => e.chain().focus().toggleTaskList().run()),
        table: () => run((e) => e.chain().focus().insertTable({ rows: 2, cols: 3, withHeaderRow: true }).run()),
        tableOp: (op) =>
          run((e) => {
            const c = e.chain().focus();
            const map = {
              rowBefore: () => c.addRowBefore(),
              rowAfter: () => c.addRowAfter(),
              colBefore: () => c.addColumnBefore(),
              colAfter: () => c.addColumnAfter(),
              delRow: () => c.deleteRow(),
              delCol: () => c.deleteColumn(),
              delTable: () => c.deleteTable(),
            };
            return map[op]().run();
          }),
        insertMedia: (files, at, captions) =>
          run((e) => {
            if (files.length === 0) return;
            const make = (file: string) => ({
              type: mediaKind(file) === 'audio' ? 'audioClip' : mediaKind(file) === 'image' ? 'pictureFile' : 'mediaFile',
              attrs: { file, caption: captions?.[file] ?? defaultCaption(file) },
            });
            // Pictures sit in the line of text (side by side); every other attachment is a block of its own.
            const groups: { pics: boolean; nodes: ReturnType<typeof make>[] }[] = [];
            for (const f of files) {
              const pics = mediaKind(f) === 'image';
              const last = groups[groups.length - 1];
              if (last && last.pics === pics) last.nodes.push(make(f));
              else groups.push({ pics, nodes: [make(f)] });
            }
            let where = at;
            for (const g of groups) {
              const c = e.chain().focus();
              if (where !== undefined) {
                const pos = Math.min(where, e.state.doc.content.size);
                const inLine = e.state.doc.resolve(pos).parent.inlineContent;
                // dropped between two blocks: the pictures get a line of their own
                c.insertContentAt(pos, g.pics && !inLine ? [{ type: 'paragraph', content: g.nodes }] : g.nodes).run();
                where = undefined; // the rest follows the caret
              } else c.insertContent(g.nodes).run();
              // The caret goes after the new attachment (typing must never replace it).
              const sel = e.state.selection;
              if (sel instanceof NodeSelection) {
                e.view.dispatch(e.state.tr.setSelection(Selection.near(e.state.doc.resolve(sel.to), 1)).scrollIntoView());
              }
            }
          }),
        insertEmbed: (src, height, caption, width = 'full') =>
          run((e) => {
            e.chain().focus().insertContent({ type: 'embed', attrs: { src, height, width, caption } }).run();
            // the caret goes to the line after it (typing must never replace the player)
            const sel = e.state.selection;
            if (sel instanceof NodeSelection) {
              e.view.dispatch(e.state.tr.setSelection(Selection.near(e.state.doc.resolve(sel.to), 1)).scrollIntoView());
            }
          }),
        renameMedia: (map) => {
          const e = ed();
          if (!e || map.size === 0) return;
          const tr = e.state.tr;
          e.state.doc.descendants((n, pos) => {
            const to = n.type.name === 'audioClip' || n.type.name === 'mediaFile' || n.type.name === 'pictureFile' ? map.get(String(n.attrs.file)) : undefined;
            if (to) tr.setNodeMarkup(pos, undefined, { ...n.attrs, file: to });
          });
          if (tr.docChanged) e.view.dispatch(tr);
        },
        callout: () => run((e) => e.chain().focus().toggleCallout('note').run()),
        calloutKind: (kind) => run((e) => void e.chain().focus().updateAttributes('callout', { kind }).run()),
        calloutTitle: (title) =>
          run((e) => void e.chain().updateAttributes('callout', { title: title.replace(/\s+/g, ' ').slice(0, 80) }).run()),
        calloutRemove: () => run((e) => void e.chain().focus().unsetCallout().run()),
        checklistAll: (done) =>
          run((e) => {
            const a = ancestor(e, 'taskList');
            if (!a) return;
            const start = e.state.selection.$from.before(a[0]);
            e.chain()
              .focus()
              .command(({ tr }) => {
                tr.doc.nodeAt(start)?.descendants((n, pos) => {
                  if (n.type.name === 'taskItem' && !!n.attrs.checked !== done) tr.setNodeMarkup(start + 1 + pos, undefined, { ...n.attrs, checked: done });
                });
                return true;
              })
              .run();
          }),
        checklistClearDone: () =>
          run((e) => {
            const a = ancestor(e, 'taskList');
            if (!a) return;
            const start = e.state.selection.$from.before(a[0]);
            e.chain()
              .focus()
              .command(({ tr }) => {
                const list = tr.doc.nodeAt(start);
                if (!list) return false;
                const spans: [number, number][] = [];
                list.descendants((n, pos) => {
                  if (n.type.name === 'taskItem' && n.attrs.checked) {
                    spans.push([start + 1 + pos, start + 1 + pos + n.nodeSize]);
                    return false;
                  }
                  return true;
                });
                if (!spans.length) return true;
                const all = list.childCount === spans.length && spans[0][0] === start + 1;
                if (all) tr.delete(start, start + list.nodeSize);
                else for (const [f, t] of spans.reverse()) tr.delete(f, t);
                return true;
              })
              .run();
          }),
        trigger: (chars) =>
          run((e) => {
            const { from, $from } = e.state.selection;
            const before = e.state.doc.textBetween(Math.max($from.start(), from - 1), from, '\n', '\n');
            const lead = before !== '' && !/\s/.test(before) ? ' ' : '';
            e.chain().focus().insertContent({ type: 'text', text: lead + chars }).run();
          }),
        insertBookmark: (id, label) => run((e) => e.chain().focus().insertBookmark(id, label).run()),
        insertLink: (text, href) => run((e) => e.chain().focus().insertLink(text, href).run()),
        linkContext: () => {
          const e = editorRef.current;
          if (!e) return { text: '', href: null };
          if (e.state.selection.empty && e.isActive('link')) e.chain().extendMarkRange('link').run();
          const { from, to } = e.state.selection;
          const href = e.isActive('link') ? String(e.getAttributes('link').href ?? '') || null : null;
          return { text: e.state.doc.textBetween(from, to, ' ', ' ').replace(/\s+/g, ' ').trim().slice(0, 200), href };
        },
        applyLink: (text, href) => applyLink(text, href),
        removeLink: () => removeLink(),
        align: (a) => run((e) => e.chain().focus().setParaFormat({ textAlign: a === 'left' ? null : a }).run()),
        lineSpacing: (lh) => run((e) => e.chain().focus().setParaFormat({ lineHeight: lh > 0 ? lh : null }).run()),
        getHtml: () => ed()?.getHTML() ?? '',
        find: (words, opts) => {
          const e = ed();
          return e ? setFind(e, words, 0, true, opts) : { count: 0, current: 0 };
        },
        findStep: (dir) => {
          const e = ed();
          return e ? stepFind(e, dir) : { count: 0, current: 0 };
        },
        foldAll: (on) => {
          const e = ed();
          if (e) foldAll(e, on);
        },
        goToPlace: (place) => {
          const e = ed();
          if (!e) return;
          const pos = resolvePlace(e, place);
          e.chain().focus().setTextSelection(pos).run();
          const dom = e.view.domAtPos(pos).node as Node;
          const el = (dom.nodeType === Node.ELEMENT_NODE ? (dom as HTMLElement) : dom.parentElement) ?? null;
          el?.scrollIntoView?.({ block: 'start' });
        },
        getFolds: () => {
          const e = ed();
          return e ? foldSigs(e) : [];
        },
        section: () => run((e) => void e.chain().focus().insertSection().run()),
        foldSections: (on) => {
          const e = ed();
          if (e) foldSections(e, on);
        },
        getSections: () => {
          const e = ed();
          return e ? sectionSigs(e) : [];
        },
        jumpTo: (index) => {
          const e = ed();
          if (!e) return;
          let n = 0;
          let target = -1;
          e.state.doc.descendants((node, pos) => {
            if (target >= 0) return false;
            if (node.type.name === 'heading') {
              if (n === index) target = pos;
              n++;
              return false;
            }
            return true;
          });
          if (target < 0) return;
          e.chain().focus().setTextSelection(target + 1).run();
          const dom = e.view.nodeDOM(target) as HTMLElement | null;
          dom?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
        },
        getCursorPos: () => ed()?.state.selection.from ?? 0,
        scrollToPos: (pos) => {
          const e = ed();
          if (!e) return;
          const clamped = Math.max(0, Math.min(pos, e.state.doc.content.size));
          e.chain().focus().setTextSelection(clamped).run();
          const dom = e.view.domAtPos(clamped).node as Node;
          const el = (dom.nodeType === Node.ELEMENT_NODE ? (dom as HTMLElement) : dom.parentElement) ?? null;
          el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        },
        renameBookmark: (id, label) =>
          run((e) => {
            e.chain()
              .command(({ tr }) => {
                let found = false;
                tr.doc.descendants((n, pos) => {
                  if (found) return false;
                  if (n.type.name === 'bookmark' && n.attrs.id === id) {
                    tr.setNodeMarkup(pos, undefined, { ...n.attrs, label });
                    found = true;
                    return false;
                  }
                  return true;
                });
                return found;
              })
              .run();
          }),
        deleteBookmark: (id) =>
          run((e) => {
            e.chain()
              .command(({ tr }) => {
                let found = false;
                tr.doc.descendants((n, pos) => {
                  if (found) return false;
                  if (n.type.name === 'bookmark' && n.attrs.id === id) {
                    tr.delete(pos, pos + n.nodeSize);
                    found = true;
                    return false;
                  }
                  return true;
                });
                return found;
              })
              .run();
          }),
        goToBookmark: (id) => {
          const e = ed();
          if (!e) return;
          let target = -1;
          e.state.doc.descendants((node, pos) => {
            if (target >= 0) return false;
            if (node.type.name === 'bookmark' && node.attrs.id === id) {
              target = pos;
              return false;
            }
            return true;
          });
          if (target < 0) return;
          e.chain().focus().setTextSelection(target + 1).run();
          const dom = e.view.nodeDOM(target) as HTMLElement | null;
          // In Display mode the marker itself is not drawn, and scrolling to something not drawn does nothing:
          // scroll to the line (paragraph, heading, cell …) that holds it instead.
          const drawn = dom && dom.getClientRects().length > 0 ? dom : dom?.parentElement;
          drawn?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        },
      };
    },
    [emit],
  );

  const items =
    menu && props.editable
      ? menu.kind === 'slash'
        ? filterSlash(menu.query)
        : linkCandidates(menu.query, props.notes, props.selfId)
      : [];

  return (
    <>
      <EditorContent editor={editor} className="rt" />
      {menu && props.editable && menu.kind === 'slash' && items.length > 0 && (
        <SlashMenu
          items={items as SlashCommand[]}
          active={Math.min(menu.active, items.length - 1)}
          pos={menu.pos}
          onPick={pickSlash}
          onHover={(i) => setMenu((cur) => (cur ? { ...cur, active: i } : cur))}
        />
      )}
      {menu && props.editable && menu.kind === 'link' && items.length > 0 && (
        <LinkMenu
          items={items as NoteRef[]}
          active={Math.min(menu.active, items.length - 1)}
          pos={menu.pos}
          onPick={pickLink}
          onHover={(i) => setMenu((cur) => (cur ? { ...cur, active: i } : cur))}
        />
      )}
      {selBar && props.editable && !(dismissed && dismissed.from === selBar.from && dismissed.to === selBar.to) && (
        <SelectionBar
          state={selBar}
          onAction={barAction}
          hlColor={hlColorSt}
          onHighlightColor={(c) => { const e = editorRef.current; if (e && e.isEditable) highlightPick(e, c); }}
          onApplyLink={applyLink}
          onRemoveLink={removeLink}
          getBookmarks={() => (editor ? bookmarksOf(editor.getJSON() as PMNode) : [])}
          notes={props.linkNotes ?? []}
          indexing={!!props.linkIndexing}
          onLinkClosed={() => editor?.commands.focus()}
          onFocusAway={dismissBar}
        />
      )}
    </>
  );
});
