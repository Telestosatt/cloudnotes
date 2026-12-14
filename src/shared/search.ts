/**
 * Note search: what is looked at (title, ID, bookmark names, picture/file captions, body text) and how matches are
 * ranked and shown. Pure functions, shared by the browser; no storage or network here.
 */
import { makeSnippet } from './snippet';
import { extractBookmarks } from './bookmarks';

export interface IndexedBookmark {
  id: string;
  label: string;
}

/** One note as the search sees it. `text` is the body without markup and without attachment lines; `captions` are the attachment captions. */
export interface SearchRecord {
  id: string;
  title: string;
  folder: string;
  created: string;
  updated: string;
  starred: boolean;
  text: string;
  captions: string[];
  /** The note's bookmarks. Missing in records saved before bookmarks were indexed (those are read again). */
  bookmarks?: IndexedBookmark[];
  /** The note file's size in bytes, and the size of its media files (missing = not counted yet). Used for folder sizes. */
  textBytes?: number;
  mediaBytes?: number;
}

export type MatchKind = 'title' | 'id' | 'bookmark' | 'caption' | 'body';

export interface SearchHit {
  id: string;
  /** Where the words were found. */
  kinds: MatchKind[];
  /** A short piece of the caption / body around the first match (empty when only the title or ID matched). */
  captionExcerpt: string;
  bodyExcerpt: string;
  /** The bookmarks whose name or ID contains a searched word, best first (all words, then some). */
  bookmarks: IndexedBookmark[];
}

const MEDIA_LINE = /!\[((?:\\.|[^\]\\])*)\]\(media\/([^)\s]*)(?:\s+"[^"]*")?\)/g;

const unescapeMd = (s: string) => s.replace(/\\([\\`*_{}[\]()#+\-.!|=~<>])/g, '$1');

/** The captions of the attachments in a note body (pictures, files, voice notes), without empty ones or repeats. */
export function captionsOf(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(MEDIA_LINE)) {
    const cap = unescapeMd(m[1] ?? '').replace(/\s+/g, ' ').trim();
    if (cap && !out.includes(cap)) out.push(cap);
  }
  return out;
}

/** The body as plain words: markup removed and attachment lines left out (their captions are searched separately). */
export function bodyTextOf(body: string): string {
  return makeSnippet(body.replace(MEDIA_LINE, ' '), Number.MAX_SAFE_INTEGER);
}

/** What is stored in the search index for a body. */
export function indexTexts(body: string): { text: string; captions: string[]; bookmarks: IndexedBookmark[] } {
  return { text: bodyTextOf(body), captions: captionsOf(body), bookmarks: extractBookmarks(body) };
}

/** The words of a query: lower case, split on spaces, no repeats. A note must contain every word. */
export function queryWords(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
}

/** What the three search toggles can be: Match case, Whole words, Each word. All off = one phrase, capitals ignored, matched anywhere. */
export interface SearchOpts {
  matchCase: boolean;
  wholeWords: boolean;
  eachWord: boolean;
}
export const NO_SEARCH_OPTS: SearchOpts = { matchCase: false, wholeWords: false, eachWord: false };

/**
 * The pieces a typed query is looked for as: one phrase (spaces count as one), or, with "Each word", every word on its own.
 * Capitals are kept: the matcher decides whether they matter.
 */
export function findTerms(query: string, eachWord: boolean, matchCase = false): string[] {
  const q = query.trim();
  if (!q) return [];
  if (!eachWord) return [q.replace(/\s+/g, ' ')];
  const seen = new Set<string>();
  return q.split(/\s+/).filter((w) => {
    const k = matchCase ? w : w.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;
export interface MatchOpts {
  matchCase: boolean;
  wholeWords: boolean;
}
export const NO_MATCH_OPTS: MatchOpts = { matchCase: false, wholeWords: false };

const reCache = new Map<string, RegExp>();
/** One regular expression per term (a term's own spaces match any run of spaces); kept for the next search. */
function termRegex(term: string, matchCase: boolean): RegExp | null {
  const key = `${matchCase ? 'c' : 'i'}|${term}`;
  let re = reCache.get(key);
  if (!re) {
    const parts = term.split(/\s+/).filter(Boolean);
    if (parts.length === 0) return null;
    re = new RegExp(parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), matchCase ? 'gu' : 'giu');
    if (reCache.size > 64) reCache.clear();
    reCache.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}
const insideWord = (text: string, a: number, b: number) => (a > 0 && WORD_CHAR.test(text[a - 1]!)) || (b < text.length && WORD_CHAR.test(text[b]!));

/** Where each term occurs in the text, as [from, to) pairs: in order, a term's own spaces matching any run of spaces. */
export function termRanges(text: string, terms: string[], opts: MatchOpts = NO_MATCH_OPTS): [number, number][] {
  const out: [number, number][] = [];
  for (const term of terms) {
    const re = termRegex(term, opts.matchCase);
    if (!re) continue;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const a = m.index;
      const b = a + m[0].length;
      if (opts.wholeWords && insideWord(text, a, b)) {
        re.lastIndex = a + 1; // a longer word: look on from the next letter
        continue;
      }
      out.push([a, b]);
    }
  }
  return out;
}

/** True when the term occurs in the text (the quick form of termRanges: it stops at the first place). */
export function hasTerm(text: string, term: string, opts: MatchOpts = NO_MATCH_OPTS): boolean {
  const re = termRegex(term, opts.matchCase);
  if (!re) return false;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!opts.wholeWords || !insideWord(text, m.index, m.index + m[0].length)) return true;
    re.lastIndex = m.index + 1;
  }
  return false;
}

/** Cuts about `width` characters around the first occurrence of any term, with … where the text goes on. */
export function excerptAround(text: string, words: string[], width = 150, opts: MatchOpts = NO_MATCH_OPTS): string {
  const first = termRanges(text, words, opts).reduce((m, [i]) => Math.min(m, i), Infinity);
  if (first === Infinity) return '';
  const at = first;
  if (text.length <= width) return text;
  const start = Math.max(0, Math.min(at - Math.floor(width / 3), text.length - width));
  const end = Math.min(text.length, start + width);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

/** Splits text into pieces so the matching words can be shown in bold. */
export function highlightParts(text: string, words: string[], opts: MatchOpts = NO_MATCH_OPTS): { text: string; hit: boolean }[] {
  if (!text || words.length === 0) return [{ text, hit: false }];
  const mark = new Array<boolean>(text.length).fill(false);
  for (const [a, b] of termRanges(text, words, opts)) for (let k = a; k < b; k++) mark[k] = true;
  const parts: { text: string; hit: boolean }[] = [];
  let cur = '';
  let curHit = mark[0] ?? false;
  for (let i = 0; i < text.length; i++) {
    if (mark[i] !== curHit) {
      parts.push({ text: cur, hit: curHit });
      cur = '';
      curHit = mark[i]!;
    }
    cur += text[i];
  }
  parts.push({ text: cur, hit: curHit });
  return parts;
}

/** Checks one note against the terms. Returns null unless every term appears somewhere in the note (a phrase must sit in one place). */
export function matchNote(rec: SearchRecord, words: string[], opts: MatchOpts = NO_MATCH_OPTS): SearchHit | null {
  if (words.length === 0) return null;
  const caps = rec.captions;
  const bms = rec.bookmarks ?? [];
  const bmHay = bms.map((b) => `${b.label}\n${b.id}`);
  const hasAll = (hay: string) => words.every((w) => hasTerm(hay, w, opts));
  const hasAny = (hay: string) => words.some((w) => hasTerm(hay, w, opts));
  const fields = [rec.title, rec.id, ...bmHay, ...caps, rec.text];
  if (!words.every((w) => fields.some((f) => hasTerm(f, w, opts)))) return null;
  const kinds: MatchKind[] = [];
  if (hasAny(rec.title)) kinds.push('title');
  if (hasAny(rec.id)) kinds.push('id');
  const bmHits = bms
    .map((b, i) => ({ b, all: hasAll(bmHay[i]!), any: hasAny(bmHay[i]!) }))
    .filter((x) => x.any)
    .sort((a, c) => Number(c.all) - Number(a.all))
    .map((x) => x.b);
  if (bmHits.length) kinds.push('bookmark');
  const capIdx = caps.findIndex((c) => hasAny(c));
  if (capIdx >= 0) kinds.push('caption');
  const inBody = hasAny(rec.text);
  if (inBody) kinds.push('body');
  // a term can sit in two places (title and caption); every term still has to be somewhere, which the check above made sure of
  return {
    id: rec.id,
    kinds,
    captionExcerpt: capIdx >= 0 ? caps[capIdx]! : '',
    bodyExcerpt: inBody ? excerptAround(rec.text, words, 150, opts) : '',
    bookmarks: bmHits,
  };
}

// bookmark sits between ID and caption without changing how the other kinds compare (bookmark + body < ID, caption + body < bookmark)
const RANK: Record<MatchKind, number> = { title: 8, id: 6, bookmark: 4.5, caption: 3, body: 1 };

/**
 * Searches the records. `inFolder` limits the search to a folder and everything below it ('' = everywhere).
 * Best matches first: title, then ID, then bookmark name, then caption, then body; newer notes first within the same rank.
 */
export function searchNotes(records: Iterable<SearchRecord>, query: string, inFolder = '', opts?: SearchOpts): { rec: SearchRecord; hit: SearchHit }[] {
  // without toggles: the words, each on its own, capitals ignored (the way the quick search of the command palette works)
  const o = opts ?? { ...NO_SEARCH_OPTS, eachWord: true };
  const words = findTerms(query, o.eachWord, o.matchCase);
  if (words.length === 0) return [];
  const out: { rec: SearchRecord; hit: SearchHit; score: number }[] = [];
  for (const rec of records) {
    if (inFolder && rec.folder !== inFolder && !rec.folder.startsWith(`${inFolder}/`)) continue;
    const hit = matchNote(rec, words, o);
    if (hit) out.push({ rec, hit, score: hit.kinds.reduce((n, k) => n + RANK[k], 0) });
  }
  out.sort((a, b) => b.score - a.score || b.rec.updated.localeCompare(a.rec.updated) || a.rec.title.localeCompare(b.rec.title));
  return out.map(({ rec, hit }) => ({ rec, hit }));
}
