import { HttpError } from '../env';
import type { ByteRange, Storage, StorageRead } from '../storage/types';
import { DEFAULT_LIMITS, type MediaLimits, PARTS_MANIFEST, isInline, isMediaName, mediaExt, mediaKind, mediaType, partCountFor, partFileName, PARTS_DIR } from '../../shared/media';
import { BUNDLE_RE, bad, requireFolder } from './common';
import { findBundle } from './names';

/** Attached files in a note's media folder: upload (also in parts), download with ranges, delete. */

/** The folder segments of a note's bundle, or a 404 when the note is gone. */
export async function bundleSegs(p: Storage, folder: string[], id: string): Promise<string[]> {
  const kids = await requireFolder(p, folder);
  const bundle = findBundle(kids, id);
  if (!bundle) throw new HttpError(404, 'Note not found. It may have been moved or deleted. Refresh the note list.');
  return [...folder, bundle.name];
}

export function mediaName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw : '';
  if (!isMediaName(name)) throw bad('That is not a supported media file name.');
  return name;
}

export interface MediaPart {
  /** 1-based number of this piece. */
  index: number;
  /** How many pieces the whole file has. */
  parts: number;
  /** Size of the whole file in bytes. */
  total: number;
  /** Size of every piece except the last one, in bytes. */
  partSize: number;
}

/** Wraps a stream so the upload has a known length (no chunked encoding), which WebDAV servers expect. */
export function fixedLength(body: ReadableStream, size: number): ReadableStream {
  if (typeof FixedLengthStream === 'undefined') return body;
  const fls = new FixedLengthStream(size);
  void body.pipeTo(fls.writable).catch(() => undefined);
  return fls.readable;
}

export async function ensureMediaFolder(p: Storage, bundle: string[]) {
  // A note made before media existed may not have the folder yet; "already there" is fine.
  await p.ensureDir([...bundle, 'media'], 'create the media folder');
}

/**
 * Stores one media file in <note>.note/media/. The note.md is not touched: it only holds the caption line.
 * Existing files are never renamed or re-written by anything else, so editing text or a caption costs no upload.
 *
 * `data` may be a stream (it is passed straight on to the storage without being held in memory) or a buffer.
 * A file bigger than the user's single-file limit (and never more than the server's request limit) arrives as numbered parts (`part`), kept in a folder `_parts/<file name>` inside media/; the
 * manifest that makes them readable is written only after the last part, so a half-finished upload never shows.
 */
export async function putMedia(
  p: Storage,
  folder: string[],
  id: string,
  rawName: unknown,
  data: ArrayBuffer | ReadableStream,
  opts: { size?: number; part?: MediaPart; limits?: MediaLimits } = {},
): Promise<{ name: string; size: number }> {
  const name = mediaName(rawName);
  const size = data instanceof ArrayBuffer ? data.byteLength : (opts.size ?? 0);
  if (!(size > 0)) throw bad('The file is empty.');
  const part = opts.part;
  const limits = opts.limits ?? DEFAULT_LIMITS;
  if (part) {
    const okInts = [part.index, part.parts, part.total, part.partSize].every((n) => Number.isInteger(n) && n > 0);
    if (!okInts || part.partSize > limits.maxRequestBytes || part.index > part.parts || part.parts !== partCountFor(part.total, part.partSize))
      throw bad('These file parts do not add up.');
    if (part.parts > limits.maxParts) throw new HttpError(413, `This file is too large for this part size (at most ${limits.maxParts} parts).`);
    const expected = part.index < part.parts ? part.partSize : part.total - part.partSize * (part.parts - 1);
    if (size !== expected) throw bad('A file part has the wrong size.');
  } else if (size > limits.maxRequestBytes) {
    throw new HttpError(413, `This file is too big for one piece (this server accepts ${Math.floor(limits.maxRequestBytes / 1048576)} MB per request); it has to be sent in parts.`);
  }
  const bundle = await bundleSegs(p, folder, id);
  await ensureMediaFolder(p, bundle);
  const body = data instanceof ArrayBuffer ? data : fixedLength(data, size);
  const put = (segs: string[], b: ArrayBuffer | ReadableStream, type: string) => p.writeFile(segs, b, type, 10 * 60_000);
  if (!part) {
    await put([...bundle, 'media', name], body, mediaType(name));
    return { name, size };
  }
  const dir = [...bundle, 'media', PARTS_DIR, name];
  if (part.index === 1) {
    // A new attempt: forget what an earlier, unfinished one left behind.
    await p.remove(dir, true);
    for (const d of [dir.slice(0, -1), dir]) {
      await p.ensureDir(d, 'create a folder for the file parts');
    }
  }
  await put([...dir, partFileName(part.index)], body, 'application/octet-stream');
  if (part.index === part.parts) {
    await p.writeText([...dir, PARTS_MANIFEST], JSON.stringify({ version: 1, size: part.total, partSize: part.partSize, parts: part.parts }));
  }
  return { name, size: part.total };
}

/** Deletes one media file of a note (used after Save when a file was removed from the text, so no storage is wasted). */
export async function deleteMedia(p: Storage, folder: string[], id: string, rawName: unknown): Promise<void> {
  const name = mediaName(rawName);
  const bundle = await bundleSegs(p, folder, id);
  await p.remove([...bundle, 'media', name], false);
  // The parts of a split file, if any; the shared _parts folder goes too once nothing is left in it.
  const parts = [...bundle, 'media', PARTS_DIR];
  await p.remove([...parts, name], true);
  const left = await p.list(parts);
  if (left && left.length === 0) await p.remove(parts, true);
}

export function mediaHeaders(name: string, download: boolean): Headers {
  // Players, pictures and PDFs open in the browser; every other file type is only ever downloaded (never run from this site).
  const inline = !download && isInline(name);
  const asciiName = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const headers = new Headers({
    'Content-Type': mediaType(name),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`,
  });
  const kind = mediaKind(name);
  if (mediaExt(name) === 'pdf') return headers; // the browser's PDF viewer cannot run inside a sandbox
  // Nothing in a video or a recording can run a script, and a browser's own full-page player refuses to load a file that is
  // served with `sandbox` (opening a video in a new tab showed "No video with supported format and MIME type found"). So these
  // two get no sandbox; they may only load themselves. Everything else keeps the sandbox.
  headers.set(
    'Content-Security-Policy',
    kind === 'video' || kind === 'audio' ? "default-src 'none'; media-src 'self'" : "sandbox; default-src 'none'; media-src 'self'; img-src 'self'",
  );
  return headers;
}

/** Joins the parts of a split file back into one stream (only the parts a Range request needs are fetched). */
export function joinParts(p: Storage, base: string[], size: number, partSize: number, start: number, end: number): ReadableStream<Uint8Array> {
  let i = Math.floor(start / partSize);
  const last = Math.floor(end / partSize);
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      for (;;) {
        if (!reader) {
          if (i > last) return ctrl.close();
          const partLen = Math.min(partSize, size - i * partSize);
          const from = Math.max(start, i * partSize) - i * partSize;
          const to = Math.min(end, i * partSize + partLen - 1) - i * partSize;
          const res = await p.readFile([...base, partFileName(i + 1)], { from, to }, 5 * 60_000);
          const whole = from === 0 && to === partLen - 1;
          if (res.status !== 'ok' || !res.body || !(res.partial || whole)) {
            if (res.status === 'ok') await res.body?.cancel().catch(() => undefined);
            return ctrl.error(new Error('A part of the file is missing.'));
          }
          reader = res.body.getReader();
          i++;
        }
        const { done, value } = await reader.read();
        if (done) {
          reader = null;
          continue;
        }
        return ctrl.enqueue(value);
      }
    },
    cancel() {
      void reader?.cancel().catch(() => undefined);
    },
  });
}

export async function getSplitMedia(p: Storage, bundle: string[], name: string, range: string | null, download: boolean): Promise<Response> {
  const dir = [...bundle, 'media', PARTS_DIR, name];
  const raw = await p.readText([...dir, PARTS_MANIFEST]);
  let m: { size?: unknown; partSize?: unknown; parts?: unknown } | null = null;
  try {
    m = raw ? JSON.parse(raw) : null;
  } catch {
    m = null;
  }
  const size = Number(m?.size);
  const partSize = Number(m?.partSize);
  if (!m || !(size > 0) || !(partSize > 0) || !Number.isInteger(m.parts) || m.parts !== Math.ceil(size / partSize))
    throw new HttpError(404, 'This file is not in the note\'s media folder.');
  let start = 0;
  let end = size - 1;
  const r = range && /^bytes=(\d*)-(\d*)$/.exec(range);
  if (r && (r[1] || r[2])) {
    if (r[1]) {
      start = Number(r[1]);
      if (r[2]) end = Math.min(end, Number(r[2]));
    } else {
      start = Math.max(0, size - Number(r[2]));
    }
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  const headers = mediaHeaders(name, download);
  headers.set('Content-Length', String(end - start + 1));
  const partial = r && (r[1] || r[2]);
  if (partial) headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  return new Response(joinParts(p, dir, size, partSize, start, end), { status: partial ? 206 : 200, headers });
}

/** Streams a media file back (with Range support, so players can seek). Split files are joined on the fly. */
export async function getMedia(
  p: Storage,
  folder: string[],
  id: string,
  rawName: unknown,
  range: string | null,
  download = false,
  hint?: string | null,
): Promise<Response> {
  const name = mediaName(rawName);
  // The browser knows the .note folder's name already: go straight to the file (one storage call instead of two).
  // If the note was renamed or moved meanwhile the file is simply not there, and the normal path below finds it.
  const wanted = byteRange(range);
  if (hint && hint.startsWith(`${id}_`) && BUNDLE_RE.test(hint) && !hint.includes('/')) {
    const fast = await p.readFile([...folder, hint, 'media', name], wanted);
    if (fast.status === 'ok') return mediaResponse(fast, name, download);
  }
  const bundle = await bundleSegs(p, folder, id);
  const res = await p.readFile([...bundle, 'media', name], wanted);
  if (res.status === 'notFound') return getSplitMedia(p, bundle, name, range, download);
  if (res.status === 'badRange') return new Response(null, { status: 416 });
  if (res.status === 'error') throw res.error;
  return mediaResponse(res, name, download);
}

/** The range a browser asked for ("bytes=0-99", "bytes=500-", "bytes=-200"), or none when it is missing or not of that shape. */
export function byteRange(range: string | null): ByteRange | undefined {
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range);
  return m ? { from: m[1] ? Number(m[1]) : undefined, to: m[2] ? Number(m[2]) : undefined } : undefined;
}

export function mediaResponse(res: Extract<StorageRead, { status: 'ok' }>, name: string, download: boolean): Response {
  const headers = mediaHeaders(name, download);
  if (res.length) headers.set('Content-Length', res.length);
  if (res.contentRange) headers.set('Content-Range', res.contentRange);
  return new Response(res.body, { status: res.partial ? 206 : 200, headers });
}

/**
 * The files in a note's media folder with the size and time the storage reports for each. Used to tell whether a picture saved in a browser
 * is still the same file. `hint` is the .note folder name when the browser knows it (one storage call instead of two).
 */
export async function listMedia(p: Storage, folder: string[], id: string, hint?: string | null) {
  let entries: Awaited<ReturnType<Storage['list']>> = null;
  if (hint && hint.startsWith(`${id}_`) && BUNDLE_RE.test(hint) && !hint.includes('/')) entries = await p.list([...folder, hint, 'media']);
  if (!entries) entries = await p.list([...(await bundleSegs(p, folder, id)), 'media']);
  const files = (entries ?? []).filter((e) => !e.isDir).map((e) => ({ name: e.name, size: e.size ?? null, modified: e.modified ?? null }));
  return { files };
}
