import { NOTE_ID_PATTERN, isInternalHref } from '../shared/links';
import { parseEmbedLine, type EmbedHeight, type EmbedWidth } from '../shared/embed';
import { matchBookmarkAt } from '../shared/bookmarks';
import { decodeMediaName, mediaKind, type MediaKind } from '../shared/media';
import { hlFromStyle, type HlColor } from '../shared/highlight';

/**
 * A small, safe Markdown reader for note.md bodies.
 *
 * It produces a tree (never an HTML string), so a note can't inject markup: the preview renders every piece of
 * text through React. Supported: headings, paragraphs, bullet/numbered/task lists (nested), tables, quotes,
 * callouts (> [!NOTE]), fenced code, dividers, **bold**, *italic*, ~~strike~~, <mark style="background:#…">highlight</mark> (the colours), <u>underline</u>,
 * font spans, links, `code` and >>>NT-1001 note links.
 */

// ---------------------------------------------------------------------------
// Fonts (shared with the toolbar)
// ---------------------------------------------------------------------------
/** The fonts of the toolbar list (bundled with the app), and the older ones that notes may still contain. */
export type FontKey = 'carlito' | 'tinos' | 'handlee' | 'jetbrains' | 'kalam' | 'patrick' | 'system' | 'serif' | 'mono' | 'hand';
/** What is written in the note for each font (a `font-family` in a span), so other Markdown readers still get a sensible font. */
export const FONT_STACKS: Record<FontKey, string> = {
  carlito: 'Carlito, Calibri, sans-serif',
  tinos: "Tinos, 'Times New Roman', serif",
  handlee: 'Handlee, cursive',
  jetbrains: "'JetBrains Mono', ui-monospace, monospace",
  kalam: 'Kalam, cursive',
  patrick: "'Patrick Hand', cursive",
  system: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, system-ui, sans-serif",
  // older notes: written as before, shown as the font that took their place
  serif: "Georgia, 'Times New Roman', serif",
  mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  hand: "'Segoe Script', 'Bradley Hand', cursive",
};
/** The font a key is shown as (older choices map to the new list). */
export const SHOWN_AS: Record<FontKey, Exclude<FontKey, 'serif' | 'mono' | 'hand'>> = {
  carlito: 'carlito', tinos: 'tinos', handlee: 'handlee', jetbrains: 'jetbrains', kalam: 'kalam', patrick: 'patrick', system: 'system',
  serif: 'tinos', mono: 'jetbrains', hand: 'handlee',
};
/** The font list (toolbar and Settings): in this order, each name shown in its own font. */
export const FONT_CHOICES: { key: Exclude<FontKey, 'serif' | 'mono' | 'hand'>; label: string }[] = [
  { key: 'carlito', label: 'Carlito' },
  { key: 'tinos', label: 'Tinos' },
  { key: 'handlee', label: 'Handlee' },
  { key: 'jetbrains', label: 'JetBrains Mono' },
  { key: 'kalam', label: 'Kalam' },
  { key: 'patrick', label: 'Patrick Hand' },
  { key: 'system', label: 'Default (system font)' },
];
export const FONT_SIZES = [8, 10, 12, 14, 18, 20, 24, 28, 32] as const;
export const FS_MIN = 6;
export const FS_MAX = 96;
/** Any whole font size in px from 6 to 96; null when it is not a usable number. */
export function cleanFontSize(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  return r >= FS_MIN && r <= FS_MAX ? r : null;
}

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, '');

/** Reads a whitelisted `style="..."` value; anything else is ignored. */
export function parseFontStyle(style: string): { family?: FontKey; size?: number } {
  const out: { family?: FontKey; size?: number } = {};
  for (const decl of style.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const value = decl.slice(i + 1).trim();
    if (prop === 'font-family') {
      const key = (Object.keys(FONT_STACKS) as FontKey[]).find((k) => squash(FONT_STACKS[k]) === squash(value));
      if (key) out.family = key;
    } else if (prop === 'font-size') {
      const m = /^(\d{1,3})px$/.exec(value);
      if (m && cleanFontSize(m[1])) out.size = cleanFontSize(m[1])!;
    }
  }
  return out;
}

export function buildSpanOpen(f: { family?: FontKey; size?: number }): string | null {
  const parts: string[] = [];
  if (f.family) parts.push(`font-family:${FONT_STACKS[f.family]}`);
  if (f.size) parts.push(`font-size:${f.size}px`);
  return parts.length ? `<span style="${parts.join(';')}">` : null;
}

// ---------------------------------------------------------------------------
// Tree types
// ---------------------------------------------------------------------------
/** How a paragraph or heading is aligned and spaced (set from the toolbar). Stored as an invisible marker at the start of the block. */
export type ParaAlign = 'left' | 'center' | 'right' | 'justify';
export interface ParaFmt {
  align?: ParaAlign;
  /** Line height as a multiple, like Word's 1.0 / 1.15 / 1.5 / 2.0 / 2.5 / 3.0. */
  lh?: number;
}
export const PARA_ALIGNS: readonly ParaAlign[] = ['left', 'center', 'right', 'justify'];
export const LINE_SPACINGS: readonly number[] = [0.5, 0.75, 1, 1.15, 1.5, 2, 2.5, 3];
export const LH_MIN = 0.5;
export const LH_MAX = 5;
/** Any line spacing between 0.5 and 5, rounded to two decimals; null when it is not a usable number. */
export function cleanLh(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n < LH_MIN || n > LH_MAX) return null;
  return Math.round(n * 100) / 100;
}

/** The marker written in front of a block's text: an empty span, which every other Markdown reader simply ignores. */
export function paraMarker(f: ParaFmt | undefined): string {
  const parts: string[] = [];
  if (f?.align && PARA_ALIGNS.includes(f.align)) parts.push(`text-align:${f.align}`);
  const lh = cleanLh(f?.lh);
  if (lh) parts.push(`line-height:${lh}`);
  return parts.length ? `<span style="${parts.join(';')}"></span>` : '';
}

/** Reads and removes the marker at the start of a block's text. Unknown or empty spans are left alone. */
export function takeParaFmt(text: string): { text: string; fmt?: ParaFmt } {
  const m = /^<span style="([^"<>]*)"><\/span>/.exec(text);
  if (!m) return { text };
  const fmt: ParaFmt = {};
  for (const part of m[1].split(';')) {
    const [k, v] = part.split(':').map((x) => x.trim());
    if (k === 'text-align' && PARA_ALIGNS.includes(v as ParaAlign)) fmt.align = v as ParaAlign;
    if (k === 'line-height' && v && cleanLh(v)) fmt.lh = cleanLh(v)!;
  }
  if (!fmt.align && !fmt.lh) return { text };
  return { text: text.slice(m[0].length), fmt };
}

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'br' }
  | { t: 'strong' | 'em' | 'del' | 'u'; c: Inline[] }
  | { t: 'mark'; color: HlColor; c: Inline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'note'; id: string }
  | { t: 'bookmark'; id: string; label: string }
  /** A picture (`![caption](media/file.png)`) sitting in a line of text, like a character. */
  | { t: 'image'; file: string; caption: string; /** Width in % of the line (10-100); missing = the picture's own size. */ width?: number; /** Vertical stretch in % of its own proportion (25-400); only together with a width. */ stretch?: number; /** Caption style, canonical (`center,bold,italic`): see cleanCapStyle. */ cap?: string }
  | { t: 'font'; family?: FontKey; size?: number; c: Inline[] };

export type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'danger';
export type Align = 'left' | 'center' | 'right' | null;

export interface ListItem {
  /** null = plain item, false = unchecked task, true = checked task */
  task: boolean | null;
  /** 0-based line of the item in the note body (used to toggle its checkbox) */
  line: number;
  blocks: Block[];
}

export type Block =
  | { t: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; c: Inline[]; line: number; fmt?: ParaFmt }
  | { t: 'p'; c: Inline[]; line: number; fmt?: ParaFmt }
  | { t: 'code'; lang: string; name?: string; v: string; line: number }
  | { t: 'quote'; c: Block[]; line: number }
  | { t: 'callout'; kind: CalloutKind; title: string; c: Block[]; line: number }
  /** A collapsible section: `> [!SECTION] Title`, then its content (anything, other sections too) as quoted lines. */
  | { t: 'section'; title: string; c: Block[]; line: number; /** `> [!TRANSCRIPT] …`: made by the Transcribe button */ kind?: 'transcript' }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[]; line: number }
  | { t: 'table'; head: Inline[][]; align: Align[]; rows: Inline[][][]; line: number }
  | { t: 'media'; kind: MediaKind; file: string; caption: string; line: number }
  | { t: 'embed'; src: string; height: EmbedHeight; width: EmbedWidth; caption: string; line: number }
  | { t: 'hr'; line: number };

// ---------------------------------------------------------------------------
// Inline parsing
// ---------------------------------------------------------------------------
const NOTE_LINK_STICKY = new RegExp(`>>>(${NOTE_ID_PATTERN})(?![A-Za-z0-9])`, 'y');
const URL_STICKY = /https?:\/\/[^\s<>"]+/iy;

const safeUrl = (u: string) => /^(https?:\/\/|mailto:)[^\s<>"]*$/i.test(u) || isInternalHref(u);

/** If a `code span` starts at `k`, the index of its closing backtick (delimiters inside code are plain text). */
function codeSpanEnd(src: string, k: number): number {
  if (src[k] !== '`') return -1;
  const end = src.indexOf('`', k + 1);
  return end > k + 1 ? end : -1;
}

/** Index of the first unescaped `token` at or after `from`, or -1. */
function findClose(src: string, from: number, token: string): number {
  for (let k = from; k <= src.length - token.length; k++) {
    if (src[k] === '\\') {
      k++;
      continue;
    }
    const ce = codeSpanEnd(src, k);
    if (ce > 0) {
      k = ce;
      continue;
    }
    if (src.startsWith(token, k)) return k;
  }
  return -1;
}

/** Closing `*` that is a single star (not part of `**`), or -1. */
function findSingleStar(src: string, from: number): number {
  for (let k = from; k < src.length; k++) {
    if (src[k] === '\\') {
      k++;
      continue;
    }
    const ce = codeSpanEnd(src, k);
    if (ce > 0) {
      k = ce;
      continue;
    }
    if (src[k] === '*') {
      let run = 1;
      while (src[k + run] === '*') run++;
      if (run === 1) return k;
      k += run - 1;
    }
  }
  return -1;
}

/** Index of the `]` that closes the `[` at `open` (no nesting), or -1. */
function findBracketEnd(src: string, open: number): number {
  for (let k = open + 1; k < src.length; k++) {
    if (src[k] === '\\') {
      k++;
      continue;
    }
    const ce = codeSpanEnd(src, k);
    if (ce > 0) {
      k = ce;
      continue;
    }
    if (src[k] === '[') return -1;
    if (src[k] === ']') return k;
  }
  return -1;
}

/** Index of the `</span>` closing the span whose content starts at `from`, honouring nested spans. */
function findSpanEnd(src: string, from: number): number {
  let depth = 1;
  let k = from;
  while (k < src.length) {
    const open = src.indexOf('<span ', k);
    const close = src.indexOf('</span>', k);
    if (close === -1) return -1;
    if (open !== -1 && open < close) {
      depth++;
      k = open + 6;
    } else {
      depth--;
      if (depth === 0) return close;
      k = close + 7;
    }
  }
  return -1;
}

const SPECIAL_ESCAPES = /[\\`*_{}[\]()#+\-.!|~=<>]/;

function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  let i = 0;
  const flush = () => {
    if (buf) {
      out.push({ t: 'text', v: buf });
      buf = '';
    }
  };

  while (i < src.length) {
    const ch = src[i];

    if (ch === '\\' && i + 1 < src.length && SPECIAL_ESCAPES.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '\n') {
      flush();
      out.push({ t: 'br' });
      i++;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out.push({ t: 'code', v: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '>' && src.startsWith('>>>', i)) {
      NOTE_LINK_STICKY.lastIndex = i;
      const m = NOTE_LINK_STICKY.exec(src);
      if (m) {
        flush();
        out.push({ t: 'note', id: m[1] });
        i += m[0].length;
        continue;
      }
    }
    if (ch === '<') {
      if (src.startsWith('<a id="', i)) {
        const bm = matchBookmarkAt(src, i);
        if (bm) {
          flush();
          out.push({ t: 'bookmark', id: bm.id, label: bm.label });
          i += bm.length;
          continue;
        }
      }
      if (src.startsWith('<u>', i)) {
        const end = src.indexOf('</u>', i + 3);
        if (end > i + 3) {
          flush();
          out.push({ t: 'u', c: parseInline(src.slice(i + 3, end)) });
          i = end + 4;
          continue;
        }
      }
      if (src.startsWith('<mark', i)) {
        const m = /^<mark(?: style="([^"<>]*)")?>/.exec(src.slice(i, i + 200));
        const end = m ? src.indexOf('</mark>', i + m[0].length) : -1;
        if (m && end > i + m[0].length) {
          flush();
          out.push({ t: 'mark', color: (m[1] && hlFromStyle(m[1])) || 'yellow', c: parseInline(src.slice(i + m[0].length, end)) });
          i = end + 7;
          continue;
        }
      }
      if (src.startsWith('<span ', i)) {
        const m = /^<span style="([^"<>]*)">/.exec(src.slice(i, i + 400));
        if (m) {
          const contentStart = i + m[0].length;
          const end = findSpanEnd(src, contentStart);
          if (end >= contentStart) {
            flush();
            const f = parseFontStyle(m[1]);
            const inner = parseInline(src.slice(contentStart, end));
            if (f.family || f.size) out.push({ t: 'font', family: f.family, size: f.size, c: inner });
            else out.push(...inner);
            i = end + 7;
            continue;
          }
        }
      }
    }
    if (ch === '*' && src.startsWith('**', i) && i + 2 < src.length && !/\s/.test(src[i + 2])) {
      let end = findClose(src, i + 2, '**');
      if (end > i + 2) {
        while (src[end + 2] === '*') end++; // closing run of 3+: take the last two stars
        flush();
        out.push({ t: 'strong', c: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (ch === '*' && i + 1 < src.length && src[i + 1] !== '*' && !/\s/.test(src[i + 1])) {
      const end = findSingleStar(src, i + 1);
      if (end > i + 1) {
        flush();
        out.push({ t: 'em', c: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '~' && src.startsWith('~~', i) && i + 2 < src.length && !/\s/.test(src[i + 2])) {
      const end = findClose(src, i + 2, '~~');
      if (end > i + 2) {
        flush();
        const inner = parseInline(src.slice(i + 2, end));
        out.push({ t: 'del', c: inner });
        i = end + 2;
        continue;
      }
    }
    if (ch === '!' && src[i + 1] === '[') {
      INLINE_IMAGE_STICKY.lastIndex = i;
      const im = INLINE_IMAGE_STICKY.exec(src);
      const imFile = im ? decodeMediaName(im[2]) : null;
      if (im && imFile && mediaKind(imFile) === 'image') {
        flush();
        const pt = parsePictureTitle(im[3]);
        out.push({ t: 'image', file: imFile, caption: im[1].replace(/\\([\\[\]])/g, '$1'), ...(pt.width ? { width: pt.width } : {}), ...(pt.stretch ? { stretch: pt.stretch } : {}), ...(pt.cap ? { cap: pt.cap } : {}) });
        i += im[0].length;
        continue;
      }
    }
    if (ch === '!' && src[i + 1] === '[') {
      // Other images are not supported: keep the source text visible instead of turning it into a link.
      const close = findBracketEnd(src, i + 1);
      if (close > 0 && src[close + 1] === '(') {
        const paren = src.indexOf(')', close + 2);
        if (paren > 0) {
          buf += src.slice(i, paren + 1);
          i = paren + 1;
          continue;
        }
      }
    }
    if (ch === '[') {
      const close = findBracketEnd(src, i);
      if (close > i + 1 && src[close + 1] === '(') {
        const paren = src.indexOf(')', close + 2);
        if (paren > 0) {
          const url = src.slice(close + 2, paren).trim();
          if (safeUrl(url)) {
            flush();
            out.push({ t: 'link', href: url, c: parseInline(src.slice(i + 1, close)) });
            i = paren + 1;
            continue;
          }
        }
      }
    }
    if ((ch === 'h' || ch === 'H') && (i === 0 || /[\s([>]/.test(src[i - 1]))) {
      URL_STICKY.lastIndex = i;
      const m = URL_STICKY.exec(src);
      if (m) {
        const url = m[0].replace(/[.,;:!?)\]'"]+$/, '');
        if (url.length > 8) {
          flush();
          out.push({ t: 'link', href: url, c: [{ t: 'text', v: url }] });
          i += url.length;
          continue;
        }
      }
    }
    buf += ch;
    i++;
  }
  flush();
  // Pictures are written one after another with a single space between them; that space is not part of the text.
  return out.filter((n, k) => !(n.t === 'text' && /^ +$/.test(n.v) && out[k - 1]?.t === 'image' && out[k + 1]?.t === 'image'));
}

// ---------------------------------------------------------------------------
// Block parsing
// ---------------------------------------------------------------------------
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const HR_RE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE_OPEN_RE = /^\s*```\s*([\w+-]*)(?:[ \t]+([^`]*?))?\s*$/;
const FENCE_CLOSE_RE = /^\s*```\s*$/;
const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const isQuoteLine = (l: string) => /^ {0,3}>(?!>)/.test(l);

const indentOf = (l: string) => {
  let n = 0;
  for (const ch of l) {
    if (ch === ' ') n++;
    else if (ch === '\t') n += 4;
    else break;
  }
  return n;
};

/** Removes up to `n` columns of leading whitespace (a tab counts as 4). */
function stripIndent(l: string, n: number): string {
  let cols = 0;
  let k = 0;
  while (k < l.length && cols < n) {
    if (l[k] === ' ') cols++;
    else if (l[k] === '\t') cols += 4;
    else break;
    k++;
  }
  return l.slice(k);
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '\\' && s[k + 1] === '|') {
      cur += '|';
      k++;
    } else if (s[k] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[k];
  }
  cells.push(cur.trim());
  return cells;
}

const isTableStart = (line: string, next: string | undefined) =>
  next !== undefined && line.includes('|') && TABLE_SEP_RE.test(next) && next.includes('-');

/** A picture inside a line of text. */
const INLINE_IMAGE_STICKY = /!\[((?:\\.|[^\]\\\n])*)\]\(media\/([^)\s]+)(?:\s+"([^"]*)")?\)/y;
/** The picture width stored as the markdown title `"width=40%"`; anything else (another title) is ignored. */
export const cleanPictureWidth = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,3}$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 10 && n <= 100 ? n : undefined;
};
/** How much a picture is stretched up or down compared with its own proportion, in % (stored as `stretch=130%` after the width). */
export const cleanPictureStretch = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{2,3}$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 25 && n <= 400 ? n : undefined;
};
export type CapAlign = 'left' | 'center' | 'right';
/** How one picture's caption looks: its own alignment (missing = the one from Settings) and styles for the whole caption. */
export interface CapStyle {
  align?: CapAlign;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
}
const CAP_WORDS = new Set(['left', 'center', 'right', 'bold', 'italic', 'underline', 'strike']);
/** Reads a caption style such as `center,bold`; anything unknown, repeated or with two alignments is not a style. */
export function parseCapStyle(v: unknown): CapStyle | undefined {
  if (typeof v !== 'string' || v === '') return undefined;
  const out: CapStyle = {};
  for (const w of v.split(',')) {
    if (!CAP_WORDS.has(w)) return undefined;
    if (w === 'left' || w === 'center' || w === 'right') {
      if (out.align) return undefined;
      out.align = w;
    } else {
      if (out[w as 'bold']) return undefined;
      out[w as 'bold'] = true;
    }
  }
  return out;
}
/** The one written form of a caption style (alignment, then bold, italic, underline, strike); undefined when it says nothing. */
export function formatCapStyle(c: CapStyle | undefined): string | undefined {
  if (!c) return undefined;
  const w = [c.align, c.bold && 'bold', c.italic && 'italic', c.underline && 'underline', c.strike && 'strike'].filter(Boolean);
  return w.length ? w.join(',') : undefined;
}
export const cleanCapStyle = (v: unknown): string | undefined => formatCapStyle(parseCapStyle(v));
/** The title after a picture in the note: `width=40% stretch=130% caption=center,bold`. Any part it does not understand voids the whole title. */
export function parsePictureTitle(title: string | undefined): { width?: number; stretch?: number; cap?: string } {
  if (!title) return {};
  let width: number | undefined;
  let stretch: number | undefined;
  let cap: string | undefined;
  for (const tok of title.split(' ')) {
    let m: RegExpExecArray | null;
    if ((m = /^width=(\d{1,3})%$/.exec(tok))) width = cleanPictureWidth(m[1]);
    else if ((m = /^stretch=(\d{2,3})%$/.exec(tok))) stretch = cleanPictureStretch(m[1]);
    else if ((m = /^caption=([a-z,]+)$/.exec(tok))) {
      cap = cleanCapStyle(m[1]);
      if (!cap) return {};
    } else return {};
  }
  return { ...(width ? { width } : {}), ...(width && stretch && stretch !== 100 ? { stretch } : {}), ...(cap ? { cap } : {}) };
}
/** A line that is only `![caption](media/file)`: an attached file (voice recording) with its caption. */
const MEDIA_LINE_RE = /^ {0,3}!\[((?:\\.|[^\]\\\n])*)\]\(media\/([^)\s]+)\)\s*$/;
export function parseMediaLine(line: string): { caption: string; file: string } | null {
  const m = MEDIA_LINE_RE.exec(line);
  const file = m ? decodeMediaName(m[2]) : null;
  if (!m || !file) return null;
  return { caption: m[1].replace(/\\([\\[\]])/g, '$1'), file };
}

/** A media line that is a block of its own: everything but a picture (a picture is part of its paragraph, like a character). */
const blockMediaLine = (line: string) => {
  const m = parseMediaLine(line);
  return m && mediaKind(m.file) !== 'image' ? m : null;
};

const startsBlock = (line: string, next: string | undefined) =>
  blockMediaLine(line) !== null ||
  parseEmbedLine(line) !== null ||
  FENCE_OPEN_RE.test(line) ||
  HEADING_RE.test(line) ||
  HR_RE.test(line) ||
  isQuoteLine(line) ||
  LIST_RE.test(line) ||
  isTableStart(line, next);

const calloutKind = (raw: string): CalloutKind => {
  const k = raw.toLowerCase();
  if (k === 'tip' || k === 'hint') return 'tip';
  if (k === 'important') return 'important';
  if (k === 'warning' || k === 'caution') return 'warning';
  if (k === 'danger' || k === 'error') return 'danger';
  return 'note';
};

function parseList(lines: string[], start: number, base: number): { block: Block; next: number } {
  const first = LIST_RE.exec(lines[start]) as RegExpExecArray;
  const indent = indentOf(first[1]);
  const ordered = /\d/.test(first[2]);
  const startNum = ordered ? parseInt(first[2], 10) : 1;
  const items: ListItem[] = [];
  let i = start;

  while (i < lines.length) {
    // blank lines between items of the same list are allowed
    if (!lines[i].trim()) {
      let j = i;
      while (j < lines.length && !lines[j].trim()) j++;
      const nx = j < lines.length ? LIST_RE.exec(lines[j]) : null;
      if (nx && indentOf(nx[1]) === indent && /\d/.test(nx[2]) === ordered) {
        i = j;
        continue;
      }
      break;
    }
    const m = LIST_RE.exec(lines[i]);
    if (!m || indentOf(m[1]) !== indent || /\d/.test(m[2]) !== ordered) break;

    const itemLine = i;
    let text = m[3];
    i++;
    const cont: string[] = [];
    while (i < lines.length) {
      const l = lines[i];
      if (!l.trim()) {
        let j = i;
        while (j < lines.length && !lines[j].trim()) j++;
        if (j < lines.length && indentOf(lines[j]) > indent) {
          while (i < j) {
            cont.push(lines[i]);
            i++;
          }
          continue;
        }
        break;
      }
      if (indentOf(l) > indent) {
        cont.push(l);
        i++;
        continue;
      }
      break;
    }

    let task: boolean | null = null;
    const tm = /^\[( |x|X)\](?:\s+(.*))?$/.exec(text);
    if (tm) {
      task = tm[1] !== ' ';
      text = tm[2] ?? '';
    }
    const nonBlank = cont.filter((l) => l.trim());
    const strip = nonBlank.length ? Math.min(...nonBlank.map(indentOf)) : 0;
    const body = [text, ...cont.map((l) => stripIndent(l, strip))];
    items.push({ task, line: base + itemLine, blocks: parseBlocks(body, base + itemLine) });
  }
  return { block: { t: 'list', ordered, start: startNum, items, line: base + start }, next: i };
}

function parseBlocks(lines: string[], base: number): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE_OPEN_RE.exec(line);
    if (fence) {
      const start = i;
      i++;
      const buf: string[] = [];
      while (i < lines.length && !FENCE_CLOSE_RE.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push({ t: 'code', lang: fence[2] && fence[1] === 'text' ? '' : fence[1], ...(fence[2] ? { name: fence[2] } : {}), v: buf.join('\n'), line: base + start });
      continue;
    }

    const h = HEADING_RE.exec(line);
    if (h) {
      const hf = takeParaFmt(h[2]);
      out.push({ t: 'heading', level: h[1].length as 1 | 2 | 3 | 4 | 5 | 6, c: parseInline(hf.text), line: base + i, ...(hf.fmt ? { fmt: hf.fmt } : {}) });
      i++;
      continue;
    }

    const media = blockMediaLine(line);
    if (media) {
      out.push({ t: 'media', kind: mediaKind(media.file), file: media.file, caption: media.caption, line: base + i });
      i++;
      continue;
    }

    const embed = parseEmbedLine(line);
    if (embed) {
      out.push({ t: 'embed', ...embed, line: base + i });
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      out.push({ t: 'hr', line: base + i });
      i++;
      continue;
    }

    if (isTableStart(line, lines[i + 1])) {
      const head = splitRow(line);
      const sep = splitRow(lines[i + 1]);
      if (head.length === sep.length) {
        const start = i;
        const align: Align[] = sep.map((c) => {
          const l = c.startsWith(':');
          const r = c.endsWith(':');
          return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
        });
        i += 2;
        const rows: Inline[][][] = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          const cells = splitRow(lines[i]);
          while (cells.length < head.length) cells.push('');
          rows.push(cells.slice(0, head.length).map(parseInline));
          i++;
        }
        out.push({ t: 'table', head: head.map(parseInline), align, rows, line: base + start });
        continue;
      }
    }

    if (isQuoteLine(line)) {
      const start = i;
      const inner: string[] = [];
      while (i < lines.length && isQuoteLine(lines[i])) {
        inner.push(lines[i].replace(/^ {0,3}>\s?/, ''));
        i++;
      }
      const co = /^\[!(\w+)\][ \t]*(.*)$/.exec(inner[0]);
      if (co && (co[1].toLowerCase() === 'section' || co[1].toLowerCase() === 'transcript')) {
        const transcript = co[1].toLowerCase() === 'transcript';
        out.push({ t: 'section', title: co[2].trim(), c: parseBlocks(inner.slice(1), base + start + 1), line: base + start, ...(transcript ? { kind: 'transcript' as const } : {}) });
      } else if (co) {
        out.push({
          t: 'callout',
          kind: calloutKind(co[1]),
          title: co[2].trim(),
          c: parseBlocks(inner.slice(1), base + start + 1),
          line: base + start,
        });
      } else {
        out.push({ t: 'quote', c: parseBlocks(inner, base + start), line: base + start });
      }
      continue;
    }

    if (LIST_RE.test(line)) {
      const r = parseList(lines, i, base);
      out.push(r.block);
      i = r.next;
      continue;
    }

    const start = i;
    const buf = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) {
      buf.push(lines[i]);
      i++;
    }
    const pf = takeParaFmt(buf.join('\n'));
    out.push({ t: 'p', c: parseInline(pf.text), line: base + start, ...(pf.fmt ? { fmt: pf.fmt } : {}) });
  }
  return out;
}

export function parseMarkdown(src: string): Block[] {
  return parseBlocks(src.replace(/\r\n?/g, '\n').split('\n'), 0);
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------
/** The visible text of a note (markup removed), used for word and character counts. */
function plainText(body: string): string {
  const out: string[] = [];
  let inFence = false;
  for (const raw of body.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      out.push(raw);
      continue;
    }
    if (HR_RE.test(raw) || (TABLE_SEP_RE.test(raw) && raw.includes('-') && raw.includes('|'))) continue;
    let l = raw
      .replace(/^ {0,3}#{1,6}\s+/, '')
      .replace(/^\s*(?:>\s?)+/, '')
      .replace(/^\[!\w+\]\s*/, '')
      .replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/, '');
    l = l
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<\/?(?:u|span|mark)[^>]*>/g, '')
      .replace(/>>>/g, '')
      .replace(/(\*|~~|`)/g, '')
      .replace(/\|/g, ' ');
    out.push(l);
  }
  return out.join('\n');
}

export function textStats(body: string): { words: number; chars: number; minutes: number } {
  const text = plainText(body).replace(/\s+/g, ' ').trim();
  const words = text ? text.split(' ').length : 0;
  return { words, chars: text.length, minutes: words === 0 ? 0 : Math.max(1, Math.ceil(words / 200)) };
}
