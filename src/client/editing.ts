import { NOTE_ID_PATTERN } from '../shared/links';
import type { FontKey } from './markdown';

/** Pure helpers for the editor's slash menu and `>>>` note-link picker, plus the toolbar state shape. */

const lineStartOf = (t: string, pos: number) => (pos <= 0 ? 0 : t.lastIndexOf('\n', pos - 1) + 1);

export interface FormatState {
  heading: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  mark: boolean;
  /** The caret is in inline code (`like this`). */
  code: boolean;
  /** The caret is in a code block. */
  codeBlock: boolean;
  /** The caret is in a quote. */
  quote: boolean;
  bullet: boolean;
  ordered: boolean;
  family: FontKey | 'sans';
  size: number;
  align: 'left' | 'center' | 'right' | 'justify';
  /** 0 = default spacing */
  lineHeight: number;
}
export const DEFAULT_FORMAT: FormatState = {
  heading: 0,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  mark: false,
  code: false,
  codeBlock: false,
  quote: false,
  bullet: false,
  ordered: false,
  family: 'sans',
  size: 0,
  align: 'left',
  lineHeight: 0,
};


export interface SlashCommand {
  id: string;
  label: string;
  hint: string;
  keywords: string[];
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { id: 'h1', label: 'Heading 1', hint: 'Large section title', keywords: ['heading', 'title', 'h1'] },
  { id: 'h2', label: 'Heading 2', hint: 'Medium section title', keywords: ['heading', 'subtitle', 'h2'] },
  { id: 'h3', label: 'Heading 3', hint: 'Small section title', keywords: ['heading', 'h3'] },
  { id: 'checklist', label: 'Checklist', hint: 'Tick-off task list', keywords: ['todo', 'task', 'check'] },
  { id: 'bullets', label: 'Bullet list', hint: 'Simple list', keywords: ['list', 'ul'] },
  { id: 'numbers', label: 'Numbered list', hint: 'Ordered list', keywords: ['list', 'ol', 'ordered'] },
  { id: 'table', label: 'Table', hint: '3 x 2 table', keywords: ['grid', 'columns'] },
  { id: 'callout', label: 'Callout', hint: 'Highlighted box (note, tip, warning …)', keywords: ['note', 'info', 'tip', 'hint', 'warning', 'caution', 'danger', 'error', 'box'] },
  { id: 'section', label: 'Collapsible section', hint: 'A titled box you can fold away (pictures, steps …)', keywords: ['section', 'collapse', 'fold', 'toggle', 'group', 'details', 'accordion'] },
  { id: 'quote', label: 'Quote', hint: 'Indented quotation', keywords: ['blockquote', 'cite'] },
  { id: 'code', label: 'Code block', hint: 'Fixed-width code', keywords: ['snippet', 'pre', 'fence'] },
  { id: 'divider', label: 'Divider', hint: 'Horizontal line', keywords: ['line', 'rule', 'hr', 'separator'] },
];

export function filterSlash(query: string): SlashCommand[] {
  const q = query.toLowerCase();
  if (!q) return SLASH_COMMANDS;
  const starts = SLASH_COMMANDS.filter((c) => c.id.startsWith(q) || c.keywords.some((k) => k.startsWith(q)));
  const rest = SLASH_COMMANDS.filter((c) => !starts.includes(c) && c.label.toLowerCase().includes(q));
  return [...starts, ...rest];
}

/** A `/command` being typed at the caret (the slash must start the line or follow whitespace). */
export function detectSlash(text: string, caret: number): { start: number; query: string } | null {
  const ls = lineStartOf(text, caret);
  const before = text.slice(ls, caret);
  const m = /(^|\s)\/([A-Za-z0-9]{0,12})$/.exec(before);
  if (!m) return null;
  return { start: ls + before.length - m[2].length - 1, query: m[2] };
}


// Note links (>>>) picker
// ---------------------------------------------------------------------------
export interface NoteRef {
  id: string;
  title: string;
  folder: string;
}

/** A note offered by the link picker's Notes tab. */
export interface LinkNote extends NoteRef {
  /** Where it lives, for display: "Notes / SAP / FI". */
  place: string;
  starred?: boolean;
  /** When it was last saved (ISO), for "most recent first". */
  updated?: string;
  /** Its bookmarks (from the search index), for the Other notes tab. */
  bookmarks?: { id: string; label: string }[];
}

/** A bookmark in another note, offered by the link picker's Other notes tab. */
export interface LinkBookmark {
  note: LinkNote;
  id: string;
  label: string;
}

/**
 * Bookmarks of the given notes matching the typed words (each word in the bookmark's name or ID, the note's title
 * or ID, or its folder). Best first: every word in the bookmark name/ID, then every word in the note title/ID,
 * then words spread over both; most recently saved note first within each group, and a note's bookmarks in the
 * order they appear in it.
 */
export function rankLinkBookmarks(notes: LinkNote[], query: string): LinkBookmark[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const tier = (x: LinkBookmark) => {
    if (!words.length) return 0;
    const bm = `${x.label}\n${x.id}`.toLowerCase();
    const nt = `${x.note.title}\n${x.note.id}`.toLowerCase();
    if (words.every((w) => bm.includes(w))) return 3;
    if (words.every((w) => nt.includes(w))) return 2;
    const place = x.note.place.toLowerCase();
    return words.every((w) => bm.includes(w) || nt.includes(w) || place.includes(w)) ? 1 : -1;
  };
  return notes
    .flatMap((note) => (note.bookmarks ?? []).map((b) => ({ note, id: b.id, label: b.label })))
    .map((x, i) => ({ x, i, t: tier(x) }))
    .filter((y) => y.t >= 0)
    .sort((a, b) => b.t - a.t || (b.x.note.updated ?? '').localeCompare(a.x.note.updated ?? '') || a.i - b.i)
    .map((y) => y.x);
}

/**
 * Notes matching the typed words (each word in the title, ID or place), best first: title starting with the first
 * word, then title containing every word, then the rest; most recently saved first within each group.
 */
export function rankLinkNotes(notes: LinkNote[], query: string): LinkNote[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const score = (n: LinkNote) => {
    const t = n.title.toLowerCase();
    if (!words.length) return 0;
    if (t.startsWith(words[0]!)) return 2;
    return words.every((w) => t.includes(w)) ? 1 : 0;
  };
  return notes
    .filter((n) => words.every((w) => `${n.title}\n${n.id}\n${n.place}`.toLowerCase().includes(w)))
    .map((n) => ({ n, s: score(n) }))
    .sort((a, b) => b.s - a.s || (b.n.updated ?? '').localeCompare(a.n.updated ?? '') || a.n.title.localeCompare(b.n.title))
    .map((x) => x.n);
}

/** A `>>>query` being typed at the caret. Returns null once the link is complete (an ID followed by a space). */
export function detectLinkTrigger(text: string, caret: number): { start: number; query: string } | null {
  const ls = lineStartOf(text, caret);
  const before = text.slice(ls, caret);
  const k = before.lastIndexOf('>>>');
  if (k < 0) return null;
  const query = before.slice(k + 3);
  if (query.length > 40 || query.includes('>')) return null;
  if (new RegExp(`^${NOTE_ID_PATTERN}\\s`).test(query)) return null;
  return { start: ls + k, query };
}

/** Notes matching what was typed after `>>>`: ID or title words, best matches first. */
export function linkCandidates(query: string, notes: NoteRef[], selfId?: string, limit = 8): NoteRef[] {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const score = (n: NoteRef) => {
    const id = n.id.toLowerCase();
    const title = n.title.toLowerCase();
    if (!q) return 3;
    if (id === q) return 0;
    if (id.startsWith(q) || title.startsWith(q)) return 1;
    const hay = `${id} ${title}`;
    return words.every((w) => hay.includes(w)) ? 2 : -1;
  };
  return notes
    .filter((n) => n.id !== selfId)
    .map((n) => ({ n, s: score(n) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || a.n.title.localeCompare(b.n.title))
    .slice(0, limit)
    .map((x) => x.n);
}

