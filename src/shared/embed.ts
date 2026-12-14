/**
 * Embedded players (YouTube, a cloud's video page …) and the list of sites allowed to show them.
 * Shared by the Worker (which turns the list into the page's security rules) and the browser (which checks a site
 * against the list and shows the player). Free of DOM and Worker APIs on purpose.
 */

/** The list starts with YouTube; it can be removed. */
export const DEFAULT_EMBED_SITES: readonly string[] = ['youtube.com'];
export const MAX_EMBED_SITES = 50;

// A host name: letters, digits and hyphens in dot-separated parts, at least two parts (so "localhost" or a bare
// word is never accepted). Nothing that could add to or break the security rules ( ; ' * space , / ) can pass.
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOST_RE = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})+$`);

/**
 * Turns what was typed into the list ("vimeo.com", "https://www.YouTube.com/watch?v=…", "*.vimeo.com")
 * into a plain host name, or null when it is not a usable site.
 */
export function normalizeSite(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let s = raw.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^\*\./, '');
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = `https://${s}`;
  let host: string;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    host = u.hostname;
  } catch {
    return null;
  }
  host = host.replace(/\.$/, '');
  return HOST_RE.test(host) ? host : null;
}

/** Keeps only usable, distinct sites (at most MAX_EMBED_SITES), in the order given. */
export function sanitizeSites(raw: unknown, fallback: readonly string[] = DEFAULT_EMBED_SITES): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const out: string[] = [];
  for (const v of raw) {
    const h = normalizeSite(v);
    if (h && !out.includes(h)) out.push(h);
    if (out.length >= MAX_EMBED_SITES) break;
  }
  return out;
}

/** A site on the list also covers its sub-sites: "youtube.com" allows www.youtube.com, m.youtube.com … */
export function siteAllowed(host: string, sites: readonly string[]): boolean {
  const h = host.toLowerCase();
  return sites.some((s) => h === s || h.endsWith(`.${s}`));
}

/** The frame-src part of the security rules for the list: each site and its sub-sites, over https only. */
export function frameSources(sites: readonly string[]): string {
  return sanitizeSites(sites, [])
    .map((s) => `https://${s} https://*.${s}`)
    .join(' ');
}

// ---------------------------------------------------------------------------
// The embed itself: what is pasted, how big it is, and how it is kept in note.md
// ---------------------------------------------------------------------------

/** The box's height: 'auto' (a video's own 16:9 shape), 'tall' (9:16, a YouTube Short) or a number of pixels. */
export type EmbedHeight = 'auto' | 'tall' | number;
export const EMBED_SIZES = { S: 360, M: 600, L: 800 } as const;
export const EMBED_MIN = 150;
export const EMBED_MAX = 2000;
export const DEFAULT_EMBED_HEIGHT = EMBED_SIZES.M;

export function cleanEmbedHeight(v: unknown): EmbedHeight | null {
  if (v === 'auto' || v === 'tall') return v;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,5}$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= EMBED_MIN && n <= EMBED_MAX ? n : null;
}

/** The box's width: the whole note ('full'), three quarters or half of it, or a number of pixels (never wider than the note). */
export type EmbedWidth = 'full' | '75%' | '50%' | number;
export const EMBED_WIDTHS = ['full', '75%', '50%'] as const;
export const EMBED_W_MIN = 200;
export const EMBED_W_MAX = 3000;

export function cleanEmbedWidth(v: unknown): EmbedWidth | null {
  if (v === 'full' || v === '75%' || v === '50%') return v;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,5}$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= EMBED_W_MIN && n <= EMBED_W_MAX ? n : null;
}

export interface EmbedTarget {
  /** The player's address (what the frame shows). */
  src: string;
  /** Its site, exactly as it must be on the allowed list. */
  host: string;
  /** A video site the app knows: its height can follow the video's shape. */
  video: boolean;
  /** The height to start with: from the pasted code, the video's shape, or Medium. */
  height: EmbedHeight;
}

const decodeEntities = (s: string) =>
  s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/** YouTube's t=/start= ("90", "90s", "1m30s", "1h2m3s") in seconds, or 0. */
function seconds(v: string | null): number {
  if (!v) return 0;
  if (/^\d+s?$/.test(v)) return parseInt(v, 10);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(v);
  return m && v ? (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) : 0;
}
const YT_ID = /^[A-Za-z0-9_-]{6,20}$/;

/** A known video page turned into its player address, or null when it is not one. */
function knownPlayer(u: URL): { src: string; tall: boolean } | null {
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  if (host === 'youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com') {
    let id = '';
    let tall = false;
    if (host === 'youtu.be') id = parts[0] ?? '';
    else if (parts[0] === 'watch') id = u.searchParams.get('v') ?? '';
    else if (parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed' || parts[0] === 'v') {
      id = parts[1] ?? '';
      tall = parts[0] === 'shorts';
    } else if (parts[0] === 'playlist') id = '';
    else return null;
    const list = u.searchParams.get('list');
    const q = new URLSearchParams();
    if (list && /^[A-Za-z0-9_-]+$/.test(list)) q.set('list', list);
    const start = seconds(u.searchParams.get('t') ?? u.searchParams.get('start'));
    if (start > 0) q.set('start', String(start));
    const base = host === 'youtube-nocookie.com' ? 'https://www.youtube-nocookie.com/embed/' : 'https://www.youtube.com/embed/';
    if (id === 'videoseries' && q.has('list')) return { src: `${base}videoseries?${q}`, tall: false };
    if (!YT_ID.test(id)) return q.has('list') ? { src: `${base}videoseries?${q}`, tall: false } : null;
    return { src: `${base}${id}${[...q.keys()].length ? `?${q}` : ''}`, tall };
  }
  if (host === 'vimeo.com' && /^\d+$/.test(parts[0] ?? '')) {
    const hash = parts[1] && /^[0-9a-f]+$/i.test(parts[1]) ? `?h=${parts[1]}` : '';
    return { src: `https://player.vimeo.com/video/${parts[0]}${hash}`, tall: false };
  }
  if (host === 'player.vimeo.com' && parts[0] === 'video' && /^\d+$/.test(parts[1] ?? '')) return { src: u.href, tall: false };
  if (host === 'loom.com' && (parts[0] === 'share' || parts[0] === 'embed') && /^[0-9a-f]{16,64}$/i.test(parts[1] ?? '')) {
    return { src: `https://www.loom.com/embed/${parts[1]}`, tall: false };
  }
  return null;
}

/**
 * The page a person can open on its own for a player address. A video player's address only works inside a frame (YouTube
 * answers "Error 153" when it is opened by itself), so a known player gives its normal video page; anything else is
 * opened as it is.
 */
export function pageOfPlayer(src: string): string {
  let u: URL;
  try {
    u = new URL(src);
  } catch {
    return src;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  if ((host === 'youtube.com' || host === 'youtube-nocookie.com') && parts[0] === 'embed' && parts[1]) {
    const q = new URLSearchParams();
    const list = u.searchParams.get('list');
    const start = u.searchParams.get('start');
    if (parts[1] === 'videoseries') {
      if (!list) return src;
      q.set('list', list);
      return `https://www.youtube.com/playlist?${q}`;
    }
    q.set('v', parts[1]);
    if (list) q.set('list', list);
    if (start && /^\d+$/.test(start)) q.set('t', `${start}s`);
    return `https://www.youtube.com/watch?${q}`;
  }
  if (host === 'player.vimeo.com' && parts[0] === 'video' && /^\d+$/.test(parts[1] ?? '')) {
    const h = u.searchParams.get('h');
    return `https://vimeo.com/${parts[1]}${h && /^[0-9a-f]+$/i.test(h) ? `/${h}` : ''}`;
  }
  if (host === 'loom.com' && parts[0] === 'embed' && /^[0-9a-f]{16,64}$/i.test(parts[1] ?? '')) return `https://www.loom.com/share/${parts[1]}`;
  return src;
}

/**
 * Reads what was pasted into the Embed tool: a link, or a site's whole embed code (<iframe …> plus any <script>,
 * which is never kept). Returns the player's address and a starting height, or a reason why it cannot be used.
 */
export function parseEmbedInput(raw: string): EmbedTarget | { error: string } {
  const text = raw.trim();
  if (!text) return { error: 'Paste a link or a site’s embed code.' };
  let address = '';
  let height: EmbedHeight | null = null;
  const frame = /<iframe\b[^>]*>/i.exec(text);
  if (frame) {
    const tag = frame[0];
    const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    address = decodeEntities((src?.[1] ?? src?.[2] ?? src?.[3] ?? '').trim());
    if (!address) return { error: 'The embed code has no address (src) in it.' };
    const attr = /\sheight\s*=\s*["']?(\d{2,5})/i.exec(tag);
    const style = /(?:^|[;\s"'])(?:min-)?height\s*:\s*(\d{2,5})px/i.exec(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)?.slice(1).find(Boolean) ?? '');
    height = cleanEmbedHeight(Number(style?.[1] ?? attr?.[1] ?? NaN));
  } else {
    if (/<[a-z]/i.test(text)) return { error: 'Only <iframe> embed codes or links can be used.' };
    address = text.split(/\s+/)[0];
  }
  if (address.startsWith('//')) address = `https:${address}`;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(address)) address = `https://${address}`;
  let u: URL;
  try {
    u = new URL(address);
  } catch {
    return { error: 'That is not a valid link.' };
  }
  if (u.protocol !== 'https:') return { error: 'Only https:// links can be embedded.' };
  const known = knownPlayer(u);
  const src = known ? known.src : u.href;
  const host = normalizeSite(src);
  if (!host) return { error: 'That is not a valid link.' };
  return { src, host, video: !!known, height: height ?? (known ? (known.tall ? 'tall' : 'auto') : DEFAULT_EMBED_HEIGHT) };
}

/**
 * In note.md an embed is one line, a normal Markdown link with a marker, so any other Markdown app shows a link:
 *   [videos.example.com](https://videos.example.com/v/abc123 "embed 600")
 * with an optional width after the height: "embed auto w50%", "embed 600 w75%", "embed 400 w640" (pixels).
 */
const EMBED_LINE_RE = /^ {0,3}\[((?:\\.|[^\]\\\n])*)\]\((https:\/\/[^\s<>"()]+) "embed(?: (auto|tall|\d{2,5}))?(?: w(75%|50%|\d{2,5}))?"\)\s*$/;

export function parseEmbedLine(line: string): { src: string; height: EmbedHeight; width: EmbedWidth; caption: string } | null {
  const m = EMBED_LINE_RE.exec(line);
  if (!m) return null;
  try {
    if (new URL(m[2]).protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return {
    caption: m[1].replace(/\\([\\[\]])/g, '$1'),
    src: m[2],
    height: cleanEmbedHeight(m[3] ?? '') ?? DEFAULT_EMBED_HEIGHT,
    width: cleanEmbedWidth(m[4] ?? 'full') ?? 'full',
  };
}

/** (The width is only written when it is not the whole note, so older embed lines stay exactly as they were.) */
export function embedLine(src: string, height: EmbedHeight, caption: string, width: EmbedWidth = 'full'): string {
  const safe = src.replace(/[\s<>"]/g, encodeURIComponent).replace(/\(/g, '%28').replace(/\)/g, '%29');
  // an empty caption is written as the site's name, so the line is a readable link in any app
  const text = caption.replace(/[\r\n]+/g, ' ').trim() || normalizeSite(src) || '';
  const cap = text.replace(/[\\[\]]/g, '\\$&');
  return `[${cap}](${safe} "embed ${height}${width === 'full' ? '' : ` w${width}`}")`;
}
