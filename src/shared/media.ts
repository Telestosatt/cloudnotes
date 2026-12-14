/**
 * Files that belong to a note. The binary lives in `<note>.note/media/<file>` on the cloud storage;
 * note.md only holds one Markdown line per file: `![caption](media/<file>)` (the file name is percent-encoded).
 * Shared by the Worker (validation, content type) and the browser (parsing, naming).
 */

export const AUDIO_EXTS = ['weba', 'ogg', 'oga', 'opus', 'm4a', 'mp3', 'wav', 'aac'] as const;
export const VIDEO_EXTS = ['mp4', 'm4v', 'webm', 'mov', 'ogv'] as const;
export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp'] as const;

const TYPES: Record<string, string> = {
  weba: 'audio/webm',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

/**
 * What the server will accept. The defaults suit the Cloudflare Workers free plan (100 MB per request, 50 calls to the
 * storage per request). A server of your own can raise them (MEDIA_MAX_REQUEST_MB and MEDIA_MAX_PARTS in its environment).
 */
export interface MediaLimits {
  /** Biggest single request body, in bytes: one file stored as one piece, or one part. */
  maxRequestBytes: number;
  /** Most parts one file may have (reading a split file needs one call to the storage per part). */
  maxParts: number;
}
export const DEFAULT_LIMITS: MediaLimits = { maxRequestBytes: 95 * 1024 * 1024, maxParts: 32 };
/** Suggested sizes for the settings, in MB; "Type your own" accepts any whole number. */
export const PART_SIZE_CHOICES = [5, 10, 25, 50, 90] as const;
export const SINGLE_FILE_CHOICES = [25, 50, 75, 95] as const;
export const DEFAULT_PART_MB = 50;
export const DEFAULT_SINGLE_MB = 95;
export const MIN_MB = 1;
export const MAX_MB = 1_000_000;
export const partBytesOf = (mb: number) => mb * 1024 * 1024;
const limitMb = (l: MediaLimits) => Math.floor(l.maxRequestBytes / (1024 * 1024));
/** The single-file limit that really applies: what you chose, but never more than the server accepts in one request. */
export const effectiveSingleMb = (singleMb: number, limits: MediaLimits = DEFAULT_LIMITS) => Math.min(singleMb, limitMb(limits));
/** A part is never bigger than the single-file limit or the server's request limit, so a split file has at least two parts. */
export const effectivePartMb = (partMb: number, singleMb: number, limits: MediaLimits = DEFAULT_LIMITS) =>
  Math.min(partMb, effectiveSingleMb(singleMb, limits));
/** Largest file overall for the given settings. */
export const maxMediaBytes = (partMb: number, singleMb: number, limits: MediaLimits = DEFAULT_LIMITS) =>
  limits.maxParts * partBytesOf(effectivePartMb(partMb, singleMb, limits));
export const partCountFor = (size: number, partBytes: number) => Math.ceil(size / partBytes);
/** Folder inside media/ that holds the numbered parts of split files, one sub-folder per file, named exactly like the file. */
export const PARTS_DIR = '_parts';
export const partFileName = (index: number) => String(index).padStart(4, '0');
export const PARTS_MANIFEST = 'manifest.json';
/** Kept for the voice recorder. */
export const MAX_AUDIO_BYTES = DEFAULT_LIMITS.maxRequestBytes;

export type MediaKind = 'audio' | 'video' | 'image' | 'file';

export function mediaExt(name: string): string {
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i + 1).toLowerCase();
}

export function mediaKind(name: string): MediaKind {
  const e = mediaExt(name);
  if ((AUDIO_EXTS as readonly string[]).includes(e)) return 'audio';
  if ((VIDEO_EXTS as readonly string[]).includes(e)) return 'video';
  if ((IMAGE_EXTS as readonly string[]).includes(e)) return 'image';
  return 'file';
}

/** True when the browser may show this file itself (a player, a picture or the PDF viewer) instead of downloading it. */
export const isInline = (name: string) => mediaKind(name) !== 'file' || mediaExt(name) === 'pdf';

/** Content type the Worker sends. Unknown types are always `application/octet-stream` (and downloaded, never shown). */
export const mediaType = (name: string): string => TYPES[mediaExt(name)] ?? 'application/octet-stream';

const BAD_CHARS = /[\\/:*?"<>|\u0000-\u001f\u007f]/;
/** A plain file name inside media/: no folders, no dot-files, no characters the cloud storage or the browser mind. */
export function isMediaName(name: string): boolean {
  return (
    typeof name === 'string' &&
    name.length >= 1 &&
    name.length <= 120 &&
    !BAD_CHARS.test(name) &&
    !name.startsWith('.') &&
    name.toLowerCase() !== PARTS_DIR && // reserved for the parts of split files
    !/[. ]$/.test(name) &&
    name === name.normalize('NFC')
  );
}

/** File name as written after `media/` in note.md (no spaces or parentheses, so the line is unambiguous). */
export const encodeMediaName = (name: string): string =>
  encodeURIComponent(name).replace(/\(/g, '%28').replace(/\)/g, '%29');

export function decodeMediaName(raw: string): string | null {
  try {
    const n = decodeURIComponent(raw).normalize('NFC');
    return isMediaName(n) ? n : null;
  } catch {
    return null;
  }
}

/** Every `![caption](media/file)` reference in a note body (decoded, unique, in order). */
export function mediaFilesIn(body: string): string[] {
  const re = /!\[(?:\\.|[^\]\\\n])*\]\(media\/([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const n = decodeMediaName(m[1]);
    if (n) seen.add(n);
  }
  return [...seen];
}

const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (now: Date) =>
  `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

/** `voice-20261128-193012-k3f9.weba` */
export function newVoiceName(ext: string, now = new Date(), rand = Math.random().toString(36).slice(2, 6)): string {
  return `voice-${stamp(now)}-${rand.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 4).padEnd(4, 'x')}.${ext}`;
}

/**
 * The name a picked / dropped / pasted file gets inside media/. It keeps the original name (so you recognise it in the
 * cloud storage), replaces characters that are not allowed, names anonymous pasted pictures `screenshot-<time>.png`,
 * and adds "(2)", "(3)"... when a file with that name is already in the note (case-insensitive).
 */
export function uniqueMediaName(original: string, taken: ReadonlySet<string>, mime = '', now = new Date()): string {
  let name = (original || '').normalize('NFC').replace(new RegExp(BAD_CHARS.source, 'g'), '_').replace(/\s+/g, ' ').trim();
  name = name.replace(/^\.+/, '').replace(/[. ]+$/, '');
  const generic = /^(image|unnamed|untitled)(\.[a-z0-9]+)?$/i.test(name);
  if (!name || generic) {
    const ext = mediaExt(name) || (mime.startsWith('image/') ? mime.slice(6).replace('jpeg', 'jpg').replace(/[^a-z0-9].*$/, '') : '') || 'bin';
    name = `${mime.startsWith('image/') || /^(png|jpe?g|gif|webp)$/i.test(ext) ? 'screenshot' : 'file'}-${stamp(now)}.${ext}`;
  }
  const dot = name.lastIndexOf('.');
  let stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  if (stem.length + ext.length > 110) stem = stem.slice(0, Math.max(1, 110 - ext.length));
  const lower = new Set([...taken].map((t) => t.toLowerCase()));
  let out = stem + ext;
  for (let n = 2; lower.has(out.toLowerCase()); n++) out = `${stem} (${n})${ext}`;
  return out;
}

/** The caption a new attachment starts with: its file name without the extension (the extension is added back by the app). */
export function defaultCaption(file: string): string {
  const dot = file.lastIndexOf('.');
  return dot > 0 ? file.slice(0, dot) : file;
}

/**
 * The file name a new attachment gets when it is uploaded for the first time: the caption, made safe for a file name,
 * plus the original extension. A number is added when the name is taken; an empty caption keeps the original name.
 */
export function nameFromCaption(caption: string, file: string, taken: ReadonlySet<string>): string {
  const dot = file.lastIndexOf('.');
  const ext = dot > 0 ? file.slice(dot) : '';
  let stem = caption.normalize('NFC').replace(new RegExp(BAD_CHARS.source, 'g'), '-').replace(/\s+/g, ' ').trim();
  if (ext && stem.toLowerCase().endsWith(ext.toLowerCase())) stem = stem.slice(0, -ext.length); // typed ".mp4" is not doubled
  stem = stem.replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (!stem) stem = dot > 0 ? file.slice(0, dot) : file;
  if (stem.length + ext.length > 110) stem = stem.slice(0, 110 - ext.length).replace(/[. ]+$/, '') || 'file';
  if ((stem + ext).toLowerCase() === PARTS_DIR) stem += '-1'; // that name is reserved
  const lower = new Set([...taken].map((t) => t.toLowerCase()));
  let out = stem + ext;
  for (let n = 2; lower.has(out.toLowerCase()); n++) out = `${stem} (${n})${ext}`;
  return out;
}

export interface MediaEntry {
  file: string;
  caption: string;
  /** True for a file that has not been uploaded yet and whose name is not fixed (so its caption decides its name). */
  rename: boolean;
}

/** New file names (old name -> new name) for the files that may still be named; every other file keeps its name. */
export function planMediaNames(entries: MediaEntry[]): Map<string, string> {
  const taken = new Set(entries.filter((e) => !e.rename).map((e) => e.file));
  const out = new Map<string, string>();
  for (const e of entries) {
    if (!e.rename || out.has(e.file)) continue;
    const name = nameFromCaption(e.caption, e.file, taken);
    taken.add(name);
    out.set(e.file, name);
  }
  return out;
}

/** Every attachment line of a note body with its caption, in order (a file used twice appears once). */
export function mediaEntriesIn(body: string, renamable: (file: string) => boolean): MediaEntry[] {
  const re = /!\[((?:\\.|[^\]\\\n])*)\]\(media\/([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const seen = new Set<string>();
  const out: MediaEntry[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const file = decodeMediaName(m[2]);
    if (!file || seen.has(file)) continue;
    seen.add(file);
    out.push({ file, caption: m[1].replace(/\\([\\[\]])/g, '$1'), rename: renamable(file) });
  }
  return out;
}

/** Rewrites the attachment lines of `body` for a set of renamed files. */
export function renameMediaInBody(body: string, renames: ReadonlyMap<string, string>): string {
  if (renames.size === 0) return body;
  return body.replace(/(\]\(media\/)([^)\s]+)((?:\s+"[^"]*")?\))/g, (all, a: string, enc: string, c: string) => {
    const to = renames.get(decodeMediaName(enc) ?? '');
    return to ? a + encodeMediaName(to) + c : all;
  });
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
