import { DEFAULT_EMBED_HEIGHT, cleanEmbedHeight, cleanEmbedWidth, embedLine } from '../shared/embed';
import { encodeMediaName } from '../shared/media';
import { isInternalHref } from '../shared/links';
import { bookmarkMarker } from '../shared/bookmarks';
import { hlOpenTag, isHlColor, type HlColor } from '../shared/highlight';
import {
  cleanFontSize,
  cleanCapStyle,
  cleanPictureStretch,
  cleanPictureWidth,
  FONT_STACKS,
  buildSpanOpen,
  parseMarkdown,
  type Align,
  type Block,
  type CalloutKind,
  type FontKey,
  type Inline,
  type ListItem,
  type ParaFmt,
  paraMarker,
} from './markdown';

/**
 * Converts between the Markdown stored in note.md and the document model of the visual editor (TipTap/ProseMirror JSON).
 *
 * Everything here is pure (no DOM, no editor instance) so it can be tested on its own.
 *
 *  - markdownToDoc(): reads the body with the app's own safe parser (markdown.ts) and builds editor JSON.
 *  - docToMarkdown(): writes editor JSON back as the same Markdown dialect, so the .note folder keeps a
 *    portable, human-readable note.md and every earlier feature (>>> links, backlinks, checklists, callouts,
 *    tables, font spans, stats, the server's link index) keeps working.
 *
 * docToMarkdown(markdownToDoc(x)) is stable: running it twice gives the same text. The app uses that to avoid
 * marking a note as "modified" just because opening it re-wrote the text in its canonical form.
 */

export interface PMMark {
  type: string;
  attrs?: Record<string, unknown>;
}
export interface PMNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: PMNode[];
  marks?: PMMark[];
  text?: string;
}

/** A transparent inline element: parsed as "nothing", used to keep empty paragraphs and to separate look-alike delimiters. */
const EMPTY = '<span style=""></span>';

const CALLOUT_KINDS: CalloutKind[] = ['note', 'tip', 'important', 'warning', 'danger'];

// ===========================================================================
// Markdown  ->  editor document
// ===========================================================================
type MarkMap = Map<string, PMMark>;

/** ` "width=40% stretch=130% caption=center,bold"` after the file name (empty when the picture has none of these). */
function pictureTitle(l: { width?: number; stretch?: number; cap?: string }): string {
  const parts = [l.width ? `width=${l.width}%` : '', l.width && l.stretch && l.stretch !== 100 ? `stretch=${l.stretch}%` : '', l.cap ? `caption=${l.cap}` : ''].filter(Boolean);
  return parts.length ? ` "${parts.join(' ')}"` : '';
}
function inlineToNodes(src: Inline[], marks: MarkMap = new Map(), out: PMNode[] = []): PMNode[] {
  const withMarks = (m: MarkMap): { marks?: PMMark[] } => (m.size ? { marks: [...m.values()] } : {});
  const nest = (type: string, mark: PMMark, c: Inline[]) => {
    const m = new Map(marks);
    m.set(type, mark);
    inlineToNodes(c, m, out);
  };
  for (const n of src) {
    switch (n.t) {
      case 'text':
        if (n.v) out.push({ type: 'text', text: n.v, ...withMarks(marks) });
        break;
      case 'br':
        out.push({ type: 'hardBreak' });
        break;
      case 'code': {
        const m = new Map(marks);
        m.set('code', { type: 'code' });
        if (n.v) out.push({ type: 'text', text: n.v, ...withMarks(m) });
        break;
      }
      case 'note':
        out.push({ type: 'noteLink', attrs: { id: n.id }, ...withMarks(marks) });
        break;
      case 'bookmark':
        out.push({ type: 'bookmark', attrs: { id: n.id, label: n.label }, ...withMarks(marks) });
        break;
      case 'image':
        out.push({ type: 'pictureFile', attrs: { file: n.file, caption: n.caption, width: n.width ?? null, stretch: n.stretch ?? null, cap: n.cap ?? null } });
        break;
      case 'strong':
        nest('bold', { type: 'bold' }, n.c);
        break;
      case 'em':
        nest('italic', { type: 'italic' }, n.c);
        break;
      case 'del':
        nest('strike', { type: 'strike' }, n.c);
        break;
      case 'mark':
        nest('highlight', { type: 'highlight', attrs: { color: n.color } }, n.c);
        break;
      case 'u':
        nest('underline', { type: 'underline' }, n.c);
        break;
      case 'link':
        nest('link', { type: 'link', attrs: { href: n.href } }, n.c);
        break;
      case 'font': {
        const prev = (marks.get('textStyle')?.attrs ?? {}) as { fontFamily?: string | null; fontSize?: number | null };
        nest(
          'textStyle',
          { type: 'textStyle', attrs: { fontFamily: n.family ?? prev.fontFamily ?? null, fontSize: n.size ?? prev.fontSize ?? null } },
          n.c,
        );
        break;
      }
    }
  }
  return out;
}

const fmtAttrs = (f?: ParaFmt): Record<string, unknown> => ({ ...(f?.align ? { textAlign: f.align } : {}), ...(f?.lh ? { lineHeight: f.lh } : {}) });

const para = (c: Inline[], f?: ParaFmt): PMNode => {
  const content = inlineToNodes(c);
  const attrs = fmtAttrs(f);
  return { type: 'paragraph', ...(Object.keys(attrs).length ? { attrs } : {}), ...(content.length ? { content } : {}) };
};

function itemToNode(it: ListItem, task: boolean): PMNode {
  const content = blocksToNodes(it.blocks);
  if (content.length === 0 || content[0].type !== 'paragraph') content.unshift({ type: 'paragraph' });
  return task
    ? { type: 'taskItem', attrs: { checked: it.task === true }, content }
    : { type: 'listItem', content };
}

function listToNodes(b: Extract<Block, { t: 'list' }>): PMNode[] {
  const out: PMNode[] = [];
  let i = 0;
  while (i < b.items.length) {
    const task = b.items[i].task !== null;
    let j = i;
    while (j < b.items.length && (b.items[j].task !== null) === task) j++;
    const content = b.items.slice(i, j).map((it) => itemToNode(it, task));
    if (task) out.push({ type: 'taskList', content });
    else if (b.ordered) out.push({ type: 'orderedList', attrs: { start: b.start + i }, content });
    else out.push({ type: 'bulletList', content });
    i = j;
  }
  return out;
}

function blocksToNodes(blocks: Block[]): PMNode[] {
  const out: PMNode[] = [];
  for (const b of blocks) {
    switch (b.t) {
      case 'p':
        out.push(para(b.c, b.fmt));
        break;
      case 'heading': {
        const content = inlineToNodes(b.c);
        out.push({ type: 'heading', attrs: { level: b.level, ...fmtAttrs(b.fmt) }, ...(content.length ? { content } : {}) });
        break;
      }
      case 'code':
        out.push({
          type: 'codeBlock',
          attrs: { language: b.lang || null, name: b.name ?? '' },
          ...(b.v ? { content: [{ type: 'text', text: b.v }] } : {}),
        });
        break;
      case 'quote': {
        const content = blocksToNodes(b.c);
        out.push({ type: 'blockquote', content: content.length ? content : [{ type: 'paragraph' }] });
        break;
      }
      case 'callout': {
        const content = blocksToNodes(b.c);
        out.push({
          type: 'callout',
          attrs: { kind: b.kind, title: b.title },
          content: content.length ? content : [{ type: 'paragraph' }],
        });
        break;
      }
      case 'section': {
        const content = blocksToNodes(b.c);
        out.push({ type: 'section', attrs: b.kind ? { title: b.title, kind: b.kind } : { title: b.title }, content: content.length ? content : [{ type: 'paragraph' }] });
        break;
      }
      case 'list':
        out.push(...listToNodes(b));
        break;
      case 'table': {
        const cell = (type: string, c: Inline[], k: number): PMNode => ({
          type,
          attrs: { align: b.align[k] ?? null },
          content: [para(c)],
        });
        out.push({
          type: 'table',
          content: [
            { type: 'tableRow', content: b.head.map((c, k) => cell('tableHeader', c, k)) },
            ...b.rows.map((r) => ({ type: 'tableRow', content: r.map((c, k) => cell('tableCell', c, k)) })),
          ],
        });
        break;
      }
      case 'hr':
        out.push({ type: 'horizontalRule' });
        break;
      case 'embed':
        out.push({ type: 'embed', attrs: { src: b.src, height: b.height, width: b.width, caption: b.caption } });
        break;
      case 'media':
        out.push(
          b.kind === 'audio'
            ? { type: 'audioClip', attrs: { file: b.file, caption: b.caption } }
            : { type: 'mediaFile', attrs: { file: b.file, caption: b.caption } },
        );
        break;
    }
  }
  return out;
}

export function markdownToDoc(md: string): PMNode {
  const content = blocksToNodes(parseMarkdown(md));
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}

// ===========================================================================
// Editor document  ->  Markdown
// ===========================================================================
interface Ctx {
  /** Inside a table cell: no line breaks, and `|` must be escaped. */
  table: boolean;
  /** Inside a heading: a `#` could be mistaken for the closing hashes. */
  heading: boolean;
}

interface LeafMarks {
  link?: string;
  family?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  highlight?: HlColor;
  underline?: boolean;
  code?: boolean;
}
interface Leaf {
  kind: 'text' | 'note' | 'bookmark' | 'br' | 'image';
  s: string;
  /** Only for kind 'bookmark': its display label (the id lives in `s`). For kind 'image' it is the caption (the file is in `s`). */
  label?: string;
  /** Only for kind 'image': width in % of the line. */
  width?: number;
  /** Only for kind 'image' with a width: vertical stretch in %. */
  stretch?: number;
  /** Only for kind 'image': how its caption looks (see cleanCapStyle). */
  cap?: string;
  m: LeafMarks;
}

const SAFE_URL_RE = /^(https?:\/\/|mailto:)[^\s<>"]*$/i;
const SAFE_URL = { test: (u: string) => SAFE_URL_RE.test(u) || isInternalHref(u) };

function leafMarks(marks: PMMark[] | undefined): LeafMarks {
  const m: LeafMarks = {};
  for (const mk of marks ?? []) {
    switch (mk.type) {
      case 'bold':
        m.bold = true;
        break;
      case 'italic':
        m.italic = true;
        break;
      case 'strike':
        m.strike = true;
        break;
      case 'highlight':
        m.highlight = isHlColor(mk.attrs?.color) ? mk.attrs.color : 'yellow';
        break;
      case 'underline':
        m.underline = true;
        break;
      case 'code':
        m.code = true;
        break;
      case 'link': {
        const href = encodeHref(String(mk.attrs?.href ?? ''));
        if (SAFE_URL.test(href)) m.link = href;
        break;
      }
      case 'textStyle': {
        const family = mk.attrs?.fontFamily;
        const size = mk.attrs?.fontSize;
        if (typeof family === 'string' && family in FONT_STACKS) m.family = family;
        if (typeof size === 'number' && cleanFontSize(size)) m.size = cleanFontSize(size)!;
        break;
      }
    }
  }
  return m;
}

/** Makes a URL safe to put inside `[text](url)` for this app's reader (no spaces or parentheses). */
function encodeHref(u: string): string {
  return u.trim().replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/"/g, '%22');
}

function toLeaves(nodes: PMNode[] | undefined): Leaf[] {
  const out: Leaf[] = [];
  for (const n of nodes ?? []) {
    if (n.type === 'text') {
      if (n.text) out.push({ kind: 'text', s: n.text, m: leafMarks(n.marks) });
    } else if (n.type === 'hardBreak') {
      out.push({ kind: 'br', s: '', m: {} });
    } else if (n.type === 'noteLink') {
      out.push({ kind: 'note', s: String(n.attrs?.id ?? ''), m: leafMarks(n.marks) });
    } else if (n.type === 'bookmark') {
      out.push({ kind: 'bookmark', s: String(n.attrs?.id ?? ''), label: String(n.attrs?.label ?? ''), m: leafMarks(n.marks) });
    } else if (n.type === 'pictureFile') {
      out.push({ kind: 'image', s: String(n.attrs?.file ?? ''), label: String(n.attrs?.caption ?? ''), width: cleanPictureWidth(n.attrs?.width), stretch: cleanPictureWidth(n.attrs?.width) ? cleanPictureStretch(n.attrs?.stretch) : undefined, cap: cleanCapStyle(n.attrs?.cap), m: {} });
    }
  }
  return out;
}

/** Backslash-escapes everything in plain text that this app's reader would otherwise treat as formatting. */
function esc(s: string, ctx: Ctx): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    switch (c) {
      case '\\':
      case '*':
      case '`':
      case '[':
      case ']':
      case '<':
        out += '\\' + c;
        break;
      case '|':
        out += ctx.table ? '\\|' : c;
        break;
      case '#':
        out += ctx.heading ? '\\#' : c;
        break;
      case '~':
      case '=':
        out += s[i + 1] === c || s[i - 1] === c ? '\\' + c : c;
        break;
      case '>':
        out += s[i + 1] === '>' && s[i + 2] === '>' ? '\\>' : c;
        break;
      case '\n':
      case '\r':
        out += ' ';
        break;
      default:
        out += c;
    }
  }
  return out;
}

const OPEN_END = /[*~=]$/;
/** True when the last character of `a` is a delimiter character that is not itself backslash-escaped. */
function endsWithBareDelimiter(a: string): boolean {
  if (!OPEN_END.test(a)) return false;
  let slashes = 0;
  for (let k = a.length - 2; k >= 0 && a[k] === '\\'; k--) slashes++;
  return slashes % 2 === 0;
}

/** Concatenates pieces, adding an invisible separator wherever two neighbours would otherwise fuse into something else. */
function joinParts(parts: string[]): string {
  let out = '';
  for (const p of parts) {
    if (!p) continue;
    if (out) {
      const last = out[out.length - 1];
      const clash = endsWithBareDelimiter(out) && p[0] === last;
      const idClash = /(>>>[A-Za-z][A-Za-z0-9]{0,9}-\d{1,12})$/.test(out) && /^[A-Za-z0-9]/.test(p);
      // `!` directly before `[` would read as an image
      const imageClash = last === '!' && p[0] === '[';
      if (clash || idClash || imageClash) out += EMPTY;
    }
    out += p;
  }
  return out;
}

type MarkKey = 'link' | 'font' | 'bold' | 'italic' | 'strike' | 'highlight' | 'underline';
const ORDER: MarkKey[] = ['link', 'font', 'bold', 'italic', 'strike', 'highlight', 'underline'];

function keyOf(l: Leaf, k: MarkKey): string | null {
  const m = l.m;
  switch (k) {
    case 'link':
      return m.link ?? null;
    case 'font':
      return m.family || m.size ? `${m.family ?? ''}|${m.size ?? ''}` : null;
    case 'highlight':
      return m.highlight ?? null;
    default:
      return m[k] ? '1' : null;
  }
}

function leafText(l: Leaf, ctx: Ctx): string {
  if (l.kind === 'br') return ctx.table ? ' ' : '\n';
  if (l.kind === 'note') return `>>>${l.s}`;
  if (l.kind === 'bookmark') return bookmarkMarker(l.s, l.label ?? '');
  if (l.kind === 'image') {
    const caption = (l.label ?? '').replace(/[\r\n]+/g, ' ').trim().replace(/[\\[\]]/g, '\\$&');
    return `![${ctx.table ? caption.replace(/\|/g, '\\|') : caption}](media/${encodeMediaName(l.s)}${pictureTitle(l)})`;
  }
  if (l.m.code && l.s && !l.s.includes('`')) {
    const v = l.s.replace(/[\r\n]+/g, ' ');
    return '`' + (ctx.table ? v.replace(/\|/g, '\\|') : v) + '`';
  }
  return esc(l.s, ctx);
}

function wrap(k: MarkKey, sample: Leaf, inner: string): string {
  const lead = /^\s*/.exec(inner)?.[0] ?? '';
  const rest = inner.slice(lead.length);
  const trail = /\s*$/.exec(rest)?.[0] ?? '';
  let core = rest.slice(0, rest.length - trail.length);
  if (!core) return inner;
  let open = '';
  let close = '';
  switch (k) {
    case 'link':
      open = '[';
      close = `](${sample.m.link})`;
      break;
    case 'font':
      open = buildSpanOpen({ family: sample.m.family as FontKey | undefined, size: sample.m.size }) ?? '';
      close = open ? '</span>' : '';
      break;
    case 'bold':
      open = close = '**';
      break;
    case 'italic':
      open = close = '*';
      break;
    case 'strike':
      open = close = '~~';
      break;
    case 'highlight':
      open = hlOpenTag(sample.m.highlight ?? 'yellow');
      close = '</mark>';
      break;
    case 'underline':
      open = '<u>';
      close = '</u>';
      break;
  }
  // `x~` inside ~~ ~~ would close one character too early.
  if ((k === 'strike' && core.endsWith('~'))) core += EMPTY;
  return lead + open + core + close + trail;
}

function ser(leaves: Leaf[], level: number, ctx: Ctx): string {
  // Pictures that touch are written with one space between them (the reader drops that space again).
  if (level === ORDER.length) return joinParts(leaves.map((l, k) => (l.kind === 'image' && leaves[k - 1]?.kind === 'image' ? ' ' : '') + leafText(l, ctx)));
  const k = ORDER[level];
  const parts: string[] = [];
  let i = 0;
  while (i < leaves.length) {
    const key = keyOf(leaves[i], k);
    let j = i + 1;
    while (j < leaves.length && keyOf(leaves[j], k) === key) j++;
    const run = leaves.slice(i, j);
    const inner = ser(run, level + 1, ctx);
    parts.push(key === null ? inner : wrap(k, run[0], inner));
    i = j;
  }
  return joinParts(parts);
}

function inlineMd(nodes: PMNode[] | undefined, ctx: Ctx): string {
  return ser(toLeaves(nodes), 0, ctx);
}

/** A line that would start a different kind of block gets its first character escaped. */
function guardLineStart(line: string): string {
  const m = /^(\s*)([\s\S]*)$/.exec(line) as RegExpExecArray;
  const lead = m[1];
  const rest = m[2];
  if (/^[-+#_]/.test(rest)) return `${lead}\\${rest}`;
  if (rest[0] === '>' && rest[1] !== '>') return `${lead}\\${rest}`;
  const num = /^(\d{1,9})([.)])(\s|$)/.exec(rest);
  if (num) return `${lead}${num[1]}\\${rest.slice(num[1].length)}`;
  return line;
}

const NO_CTX: Ctx = { table: false, heading: false };

const markerOf = (n: PMNode, ctx: Ctx): string =>
  ctx.table ? '' : paraMarker({ align: n.attrs?.textAlign as ParaFmt['align'], lh: n.attrs?.lineHeight as number | undefined });

function paragraphMd(n: PMNode, ctx: Ctx = NO_CTX): string {
  const mk = markerOf(n, ctx);
  const raw = inlineMd(n.content, ctx).replace(/^\s+/, '').replace(/\s+$/, '');
  if (!raw) return mk || EMPTY;
  return mk + raw.split('\n').map(guardLineStart).join('\n');
}

const prefixLines = (s: string, prefix: string) =>
  s
    .split('\n')
    .map((l) => (l ? prefix + l : prefix.trimEnd()))
    .join('\n');

const isList = (n: PMNode) => n.type === 'bulletList' || n.type === 'orderedList' || n.type === 'taskList';

function itemMd(item: PMNode, marker: string): string {
  const task = item.type === 'taskItem';
  const blocks = item.content ?? [];
  const parts: string[] = [];
  blocks.forEach((b, idx) => {
    let md = blockMd(b);
    if (idx === 0 && b.type === 'paragraph' && md === EMPTY && task && blocks.length === 1) md = '';
    parts.push(md);
  });
  let body = '';
  parts.forEach((p, idx) => {
    if (idx === 0) body = p;
    else {
      // a list may sit directly under the paragraph (or list) before it; anything else needs a blank line, because
      // a table row would otherwise swallow the next line
      const tight = isList(blocks[idx]) && (blocks[idx - 1].type === 'paragraph' || isList(blocks[idx - 1]));
      body += (tight ? '\n' : '\n\n') + p;
    }
  });
  const box = task ? (item.attrs?.checked ? '[x]' : '[ ]') : '';
  const head = `${marker} ${box}`;
  const width = marker.length + 1;
  const lines = body.split('\n');
  const first = lines.shift() ?? '';
  const firstLine = task ? (first ? `${head} ${first}` : head) : `${marker} ${first || EMPTY}`;
  return [firstLine, ...lines.map((l) => (l ? ' '.repeat(width) + l : l))].join('\n');
}

function listMd(n: PMNode): string {
  const start = n.type === 'orderedList' ? Number(n.attrs?.start ?? 1) || 1 : 1;
  return (n.content ?? [])
    .map((item, i) => itemMd(item, n.type === 'orderedList' ? `${start + i}.` : '-'))
    .join('\n');
}

function plainOf(n: PMNode): string {
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'hardBreak') return '\n';
  return (n.content ?? []).map(plainOf).join('');
}

function tableMd(n: PMNode): string {
  const rows = (n.content ?? []).filter((r) => r.type === 'tableRow');
  if (rows.length === 0) return '';
  const ctx: Ctx = { table: true, heading: false };
  const cellMd = (c: PMNode) =>
    (c.content ?? [])
      .map((p) => inlineMd(p.content, ctx).trim())
      .filter(Boolean)
      .join(' ');
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  const headCells = rows[0].content ?? [];
  const align = headCells.map((c) => (c.attrs?.align as Align) ?? null);
  const sep = align.map((a) => (a === 'center' ? ':---:' : a === 'right' ? '---:' : a === 'left' ? ':---' : '---'));
  const width = headCells.length;
  const out = [line(headCells.map(cellMd)), `| ${sep.join(' | ')} |`];
  for (const r of rows.slice(1)) {
    const cells = (r.content ?? []).map(cellMd);
    while (cells.length < width) cells.push('');
    out.push(line(cells.slice(0, width)));
  }
  return out.join('\n');
}

function blockMd(n: PMNode): string {
  switch (n.type) {
    case 'paragraph':
      return paragraphMd(n);
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(n.attrs?.level ?? 1) || 1));
      const text = inlineMd(n.content, { table: false, heading: true }).replace(/[\r\n]+/g, ' ').trim();
      const mk = markerOf(n, NO_CTX);
      return `${'#'.repeat(level)} ${mk}${text || (mk ? '' : EMPTY)}`;
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return listMd(n);
    case 'blockquote':
      return prefixLines(blocksMd(n.content), '> ');
    case 'callout': {
      const raw = String(n.attrs?.kind ?? 'note').toLowerCase();
      const kind = (CALLOUT_KINDS as string[]).includes(raw) ? raw : 'note';
      const title = String(n.attrs?.title ?? '').replace(/[\r\n]+/g, ' ').trim();
      const inner = n.content ?? [];
      const onlyEmpty = inner.length === 1 && inner[0].type === 'paragraph' && !(inner[0].content?.length ?? 0);
      const head = `> [!${kind.toUpperCase()}]${title ? ' ' + title : ''}`;
      return onlyEmpty || inner.length === 0 ? head : `${head}\n${prefixLines(blocksMd(inner), '> ')}`;
    }
    case 'section': {
      const title = String(n.attrs?.title ?? '').replace(/[\r\n]+/g, ' ').trim();
      let inner = n.content ?? [];
      // the editor keeps a blank line below a last picture/table so there is a place to click and type: it is not part of the text
      const last = inner[inner.length - 1];
      if (inner.length > 1 && last.type === 'paragraph' && !(last.content?.length ?? 0) && inner[inner.length - 2].type !== 'paragraph') inner = inner.slice(0, -1);
      const onlyEmpty = inner.length === 1 && inner[0].type === 'paragraph' && !(inner[0].content?.length ?? 0);
      const head = `> [!${n.attrs?.kind === 'transcript' ? 'TRANSCRIPT' : 'SECTION'}]${title ? ' ' + title : ''}`;
      return onlyEmpty || inner.length === 0 ? head : `${head}\n${prefixLines(blocksMd(inner), '> ')}`;
    }
    case 'codeBlock': {
      const lang = String(n.attrs?.language ?? '').replace(/[^\w+-]/g, '');
      const text = plainOf(n)
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((l) => (/^\s*```\s*$/.test(l) ? '​' + l : l))
        .join('\n');
      const name = String(n.attrs?.name ?? '').replace(/[`\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
      return '```' + (name ? (lang || 'text') + ' ' + name : lang) + '\n' + text + (text ? '\n' : '') + '```';
    }
    case 'horizontalRule':
      return '---';
    case 'audioClip':
    case 'mediaFile': {
      const file = encodeMediaName(String(n.attrs?.file ?? ''));
      const caption = String(n.attrs?.caption ?? '').replace(/[\r\n]+/g, ' ').trim().replace(/[\\[\]]/g, '\\$&');
      return `![${caption}](media/${file})`;
    }
    case 'embed': {
      const height = cleanEmbedHeight(n.attrs?.height) ?? DEFAULT_EMBED_HEIGHT;
      const width = cleanEmbedWidth(n.attrs?.width) ?? 'full';
      return embedLine(String(n.attrs?.src ?? ''), height, String(n.attrs?.caption ?? ''), width);
    }
    case 'table':
      return tableMd(n);
    default:
      return n.content ? blocksMd(n.content) : '';
  }
}

function blocksMd(nodes: PMNode[] | undefined): string {
  return (nodes ?? [])
    .map(blockMd)
    .filter((s) => s !== '')
    .join('\n\n');
}

const isBlankParagraph = (n: PMNode) => n.type === 'paragraph' && !(n.content?.length ?? 0);

/** The note.md body for an editor document. Empty paragraphs at the very start or end are dropped. */
export function docToMarkdown(doc: PMNode): string {
  const blocks = [...(doc.content ?? [])];
  while (blocks.length && isBlankParagraph(blocks[blocks.length - 1])) blocks.pop();
  while (blocks.length && isBlankParagraph(blocks[0])) blocks.shift();
  return blocksMd(blocks);
}

/** The text a body turns into after one trip through the editor; two bodies with the same canonical form look identical. */
export function canonicalMarkdown(md: string): string {
  return docToMarkdown(markdownToDoc(md));
}

export interface DocHeadingInfo {
  level: number;
  text: string;
}

/** Text of every heading in the document, in order (used for the table of contents). */
export function headingsOf(doc: PMNode): DocHeadingInfo[] {
  const out: DocHeadingInfo[] = [];
  const walk = (n: PMNode) => {
    if (n.type === 'heading') {
      const text = plainOf(n).replace(/\s+/g, ' ').trim();
      out.push({ level: Number(n.attrs?.level ?? 1) || 1, text: text || '(empty heading)' });
      return;
    }
    n.content?.forEach(walk);
  };
  walk(doc);
  return out;
}

export interface BookmarkEntry {
  id: string;
  label: string;
  /** A little of the surrounding text, so two bookmarks with similar names can still be told apart. */
  context: string;
}

const textOf = (nodes: PMNode[]) => nodes.map(plainOf).join('').replace(/\s+/g, ' ').trim();

/** Every bookmark in the document, in order, with a snippet of its surrounding text (used by the Bookmark
 * Manager). Every inline-bearing block in this app's document model is a paragraph or a heading (table cells
 * and list items each wrap their text in one), so walking those two types alone finds every bookmark. */
export function bookmarksOf(doc: PMNode): BookmarkEntry[] {
  const out: BookmarkEntry[] = [];
  const walk = (n: PMNode) => {
    if ((n.type === 'paragraph' || n.type === 'heading') && n.content) {
      const kids = n.content;
      kids.forEach((child, i) => {
        if (child.type !== 'bookmark') return;
        const before = textOf(kids.slice(0, i)).slice(-40);
        const after = textOf(kids.slice(i + 1)).slice(0, 40);
        const context = [before, after].filter(Boolean).join(' … ');
        out.push({ id: String(child.attrs?.id ?? ''), label: String(child.attrs?.label ?? ''), context });
      });
      return;
    }
    n.content?.forEach(walk);
  };
  walk(doc);
  return out;
}
