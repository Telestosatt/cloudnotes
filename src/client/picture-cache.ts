/**
 * Pictures you actually looked at while reading a note are kept in this browser (next to the saved copy of the note), so they show at
 * once next time. Nothing is downloaded in advance: only a picture that was shown (in the note, the viewer or a preview) is saved.
 * Audio, video and other files are never kept. Which notes keep their pictures, and for how long, is decided by the note-cache rules.
 */
import { cacheStore, type CachedPicture } from './note-cache';

/** One picture larger than this is not kept (it would use up the limit). */
const MAX_ONE = 25 * 1024 * 1024;

const urls = new Map<string, string>(); // key -> blob: URL, for the notes that were opened in this tab
const sizes = new Map<string, number>(); // blob: URL -> bytes
const busy = new Set<string>();
const keptSizes = new Map<string, number>(); // key -> bytes, for pictures just downloaded (also those not kept)
const waiting = new Map<string, ((n: number | null) => void)[]>();
const settle = (key: string, n: number | null) => {
  for (const f of waiting.get(key) ?? []) f(n);
  waiting.delete(key);
};
const keyOf = (noteId: string, file: string) => `${noteId}|${file}`;

export const pictureCache = {
  /** Makes the saved pictures of a note ready to use (call before the note is shown). */
  async preload(noteId: string): Promise<void> {
    try {
      await cacheStore.ready();
      const rows = await cacheStore.backend().getPrefix<CachedPicture>('media', `${noteId}|`);
      for (const r of rows) {
        if (urls.has(r.key) || !r.blob) continue;
        const u = URL.createObjectURL(r.blob);
        urls.set(r.key, u);
        sizes.set(u, r.bytes);
      }
    } catch {
      /* no cache: pictures load from the cloud as before */
    }
  },

  /** The saved copy of a picture as a blob: URL, if there is one. */
  urlFor: (noteId: string, file: string): string | undefined => urls.get(keyOf(noteId, file)),

  /** Size of a saved picture, from its blob: URL (a blob: URL cannot be asked for its size with fetch under our security rules). */
  sizeOfUrl: (url: string): number | undefined => sizes.get(url),

  /**
   * Size of a picture that is being shown from the cloud: learned from the download that is happening anyway, so no extra request is
   * needed. Gives null when it could not be learned (too big to keep, failed) or after `waitMs`; the caller then asks the server.
   */
  sizeWhenShown(noteId: string, file: string, waitMs = 20_000): Promise<number | null> {
    const key = keyOf(noteId, file);
    const known = keptSizes.get(key);
    if (known !== undefined) return Promise.resolve(known);
    return new Promise((resolve) => {
      let done = false;
      const finish = (n: number | null) => {
        if (done) return;
        done = true;
        window.clearTimeout(t);
        resolve(n);
      };
      const t = window.setTimeout(() => finish(null), waitMs);
      waiting.set(key, [...(waiting.get(key) ?? []), finish]);
    });
  },

  /** Called when a picture was shown from the cloud: keeps a copy (the browser's own cache normally serves this request again). */
  async keep(noteId: string, file: string, url: string, maxBytes: number): Promise<void> {
    const key = keyOf(noteId, file);
    if (urls.has(key) || busy.has(key)) return;
    busy.add(key);
    let learned: number | null = null;
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok || res.status !== 200) return;
      const blob = await res.blob();
      if (blob.size > 0) {
        learned = blob.size;
        keptSizes.set(key, blob.size);
      }
      if (!blob.type.startsWith('image/') || blob.size === 0 || blob.size > Math.min(MAX_ONE, maxBytes / 2)) return;
      await cacheStore.ready();
      const row: CachedPicture = { key, noteId, file, blob, bytes: blob.size, last: Date.now() };
      await cacheStore.backend().put('media', row);
    } catch {
      /* not kept; it simply loads from the cloud next time too */
    } finally {
      busy.delete(key);
      settle(key, learned);
    }
  },

  /** A picture was removed from the note (or the note was trashed). */
  async remove(noteId: string, file: string): Promise<void> {
    const key = keyOf(noteId, file);
    urls.delete(key);
    keptSizes.delete(key);
    try {
      await cacheStore.ready();
      await cacheStore.backend().del('media', [key]);
    } catch {
      /* ignore */
    }
  },

  /** Forget the in-memory links (after "Clear image cache" / "Clear full cache"). Pictures already on screen keep working. */
  forgetMemory() {
    urls.clear();
    sizes.clear();
    keptSizes.clear();
  },
};

/** URL parts of a picture request to our server, or null for any other URL. */
export function parseMediaUrl(src: string): { folder: string; id: string; file: string } | null {
  try {
    const here = window.location;
    const u = new URL(src, here.href);
    if (u.pathname !== '/api/notes/media' || u.origin !== here.origin) return null;
    const id = u.searchParams.get('id');
    const file = u.searchParams.get('name');
    if (!id || !file || u.searchParams.get('download') === '1') return null;
    return { folder: u.searchParams.get('folder') ?? '', id, file };
  } catch {
    return null;
  }
}
