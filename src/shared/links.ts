/**
 * Internal note links are written as `>>>NT-1001` (the note's ID).
 *
 * This file is shared by the Worker (which keeps the backlink index) and the browser (preview, link picker,
 * backlinks panel) so both always agree on what counts as a link. It must stay free of DOM and Worker APIs.
 */

import { BOOKMARK_ID_PATTERN } from './bookmarks';

/** Same shape as the IDs the server generates: a prefix of letters/digits starting with a letter, "-", then digits. */
export const NOTE_ID_PATTERN = '[A-Za-z][A-Za-z0-9]{0,9}-\\d{1,12}';
export const NOTE_ID_RE = new RegExp(`^${NOTE_ID_PATTERN}$`);

/** A fresh global regex per call: shared global regexes keep `lastIndex` state between uses. */
export const noteLinkRegex = () => new RegExp(`>>>(${NOTE_ID_PATTERN})(?![A-Za-z0-9])`, 'g');

/**
 * Links made with the editor's Link tool that stay inside the workspace. They are ordinary Markdown links, so any
 * other reader just shows the text, but the app follows them:
 *   note:NT-1008           another note
 *   note:NT-1008#BM-2000   a bookmark inside another note
 *   #BM-2000               a bookmark inside this note
 */
export interface InternalTarget {
  note: string | null;
  bookmark: string | null;
}
const INTERNAL_HREF_RE = new RegExp(`^(?:note:(${NOTE_ID_PATTERN})(?:#(${BOOKMARK_ID_PATTERN}))?|#(${BOOKMARK_ID_PATTERN}))$`);

export function parseInternalHref(href: string): InternalTarget | null {
  const m = INTERNAL_HREF_RE.exec(href.trim());
  if (!m) return null;
  return m[3] ? { note: null, bookmark: m[3] } : { note: m[1], bookmark: m[2] ?? null };
}
export const isInternalHref = (href: string) => parseInternalHref(href) !== null;

export function internalHref(t: InternalTarget): string {
  if (!t.note) return `#${t.bookmark}`;
  return t.bookmark ? `note:${t.note}#${t.bookmark}` : `note:${t.note}`;
}

/** Matches the `](note:NT-1008)` / `](note:NT-1008#BM-2000)` part of a Markdown link; group 1 is the note ID. */
const internalNoteLinkRegex = () => new RegExp(`\\]\\(note:(${NOTE_ID_PATTERN})(?:#${BOOKMARK_ID_PATTERN})?\\)`, 'g');

/**
 * IDs of the notes that `body` links to. Links inside fenced code blocks and inline code are ignored, and a
 * note linking to itself is not counted.
 */
export function extractLinkIds(body: string, selfId?: string): string[] {
  const found = new Set<string>();
  let inFence = false;
  for (const line of body.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const text = line.replace(/`[^`]*`/g, '');
    for (const m of text.matchAll(noteLinkRegex())) {
      if (m[1] !== selfId) found.add(m[1]);
    }
    for (const m of text.matchAll(internalNoteLinkRegex())) {
      if (m[1] !== selfId) found.add(m[1]);
    }
  }
  return [...found];
}

/** The note ID of the `>>>` link token containing position `pos`, or null. Used for Ctrl/Cmd+click in the editor. */
export function linkIdAt(text: string, pos: number): string | null {
  const lineStart = pos === 0 ? 0 : text.lastIndexOf('\n', pos - 1) + 1;
  const nl = text.indexOf('\n', pos);
  const lineEnd = nl === -1 ? text.length : nl;
  const line = text.slice(lineStart, lineEnd);
  const rel = pos - lineStart;
  for (const m of line.matchAll(noteLinkRegex())) {
    const s = m.index ?? 0;
    if (rel >= s && rel <= s + m[0].length) return m[1];
  }
  return null;
}
