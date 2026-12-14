/**
 * Bookmarks are zero-width point markers placed in a note's content — never a range wrapping text, so they
 * never entangle with bold/font-size/heading marks on the same word or line. A bookmark has two separate
 * things: a permanent, workspace-wide ID (generated once, never changes) and an editable display label.
 * Renaming a bookmark only ever changes the label; every existing link by ID keeps working, exactly like the
 * app's `>>>` note links already resolve by ID rather than by a frozen title.
 *
 * Serialized inline as a bare, empty anchor:
 *
 *   <a id="BM-1000" data-bm-label="Introduction"></a>
 *
 * which every other Markdown or HTML reader simply ignores (an empty element with no visible text). The ID
 * uses the same shape as note IDs (letters/digits, then "-", then digits) but its own prefix, configurable in
 * Settings — see src/server/notes.ts's BookmarksConfig (default "BM-").
 *
 * This file is shared by the Worker (future: workspace-wide bookmark discovery) and the browser (editor node,
 * Markdown parser/serializer, Bookmark Manager), so both agree on the format.
 */

export const BOOKMARK_ID_PATTERN = '[A-Za-z][A-Za-z0-9]{0,9}-\\d{1,12}';
export const BOOKMARK_ID_RE = new RegExp(`^${BOOKMARK_ID_PATTERN}$`);

/** A fresh regex per call, with the given flags: shared global/sticky regexes keep `lastIndex` state between uses. */
const bookmarkTagRe = (flags: string) => new RegExp(`<a id="(${BOOKMARK_ID_PATTERN})"(?: data-bm-label="([^"<>]*)")?></a>`, flags);

/** Matches every bookmark marker in a string. */
export const bookmarkTagRegex = () => bookmarkTagRe('g');

// `|` is escaped too (not just the HTML-unsafe characters), because a bookmark can sit inside a table cell,
// and a literal `|` there would be read as a column separator before this module ever sees the text again.
export function escapeBmLabel(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '&#124;');
}

export function unescapeBmLabel(s: string): string {
  return s.replace(/&#124;/g, '|').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

/** Builds the literal Markdown text for one bookmark marker. */
export function bookmarkMarker(id: string, label: string): string {
  return `<a id="${id}" data-bm-label="${escapeBmLabel(label)}"></a>`;
}

/** If a bookmark marker starts exactly at `pos`, its id, label and the length of the matched text; otherwise null. */
export function matchBookmarkAt(src: string, pos: number): { id: string; label: string; length: number } | null {
  const re = bookmarkTagRe('y');
  re.lastIndex = pos;
  const m = re.exec(src);
  if (!m) return null;
  return { id: m[1], label: unescapeBmLabel(m[2] ?? ''), length: m[0].length };
}

/**
 * Every bookmark marker found in `body`, in document order, deduplicated by ID. Links inside fenced code
 * blocks and inline code are ignored, mirroring extractLinkIds() in links.ts for >>> note links.
 */
export function extractBookmarks(body: string): { id: string; label: string }[] {
  const found: { id: string; label: string }[] = [];
  const seen = new Set<string>();
  let inFence = false;
  for (const line of body.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const text = line.replace(/`[^`]*`/g, '');
    for (const m of text.matchAll(bookmarkTagRegex())) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      found.push({ id: m[1], label: unescapeBmLabel(m[2] ?? '') });
    }
  }
  return found;
}
