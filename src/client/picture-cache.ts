/**
 * Pictures you actually looked at while reading a note are kept in this browser (next to the saved copy of the note), so they show at
 * once next time. Nothing is downloaded in advance: only a picture that was shown (in the note, the viewer or a preview) is saved.
 * Audio, video and other files are never kept. Which notes keep their pictures, and for how long, is decided by the note-cache rules.
 */
import { api } from './api';
import { cacheStore, type CachedPicture } from './note-cache';
import { log, loggedFetch } from './app-log';

/** One picture larger than this is not kept (it would use up the limit); the Settings choice replaces it. */
const MAX_ONE = 25 * 1024 * 1024;

const urls = new Map<string, string>(); // key -> blob: URL, for the notes that were opened in this tab
const sizes = new Map<string, number>(); // blob: URL -> bytes
const busy = new Set<string>();
const keptSizes = new Map<string, number>(); // key -> bytes, for pictures just downloaded (also those not kept)
const versions = new Map<string, { bytes: number; modified: string | null | undefined }>(); // key -> which version of the file the saved copy is
type Listing = Map<string, { size: number | null; modified: string | null }>;
const listings = new Map<string, { at: number; list: Promise<Listing | null> }>(); // noteId -> recent media list (shared by a note's pictures)
const LISTING_MS = 5000;
const askList = (folder: string, id: string, bundle?: string): Promise<Listing | null> =>
  api.mediaList(folder, id, bundle).then(
    (r) => new Map(r.files.map((f) => [f.name, { size: f.size, modified: f.modified }])),
    () => null, // offline or unreachable: nothing is compared and nothing is lost
  );
const listingFor = (folder: string, id: string, bundle?: string): Promise<Listing | null> => {
  const hit = listings.get(id);
  if (hit && Date.now() - hit.at < LISTING_MS) return hit.list;
  const list = askList(folder, id, bundle);
  listings.set(id, { at: Date.now(), list });
  return list;
};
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
        versions.set(r.key, { bytes: r.bytes, modified: r.modified });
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
  async keep(noteId: string, file: string, url: string, maxBytes: number, maxOneBytes: number = MAX_ONE): Promise<void> {
    const key = keyOf(noteId, file);
    if (urls.has(key) || busy.has(key)) return;
    busy.add(key);
    let learned: number | null = null;
    try {
      // The file's time is asked BEFORE the picture is downloaded: if the file is replaced in between, the saved copy then looks older than
      // the cloud's file and is simply downloaded again later, never the other way round.
      let modified: string | null = null;
      try {
        const where = parseMediaUrl(url);
        const listed = where ? await listingFor(where.folder, noteId, where.bundle) : null;
        modified = listed?.get(file)?.modified ?? null;
      } catch {
        /* the time could not be learned: the picture is still saved, and is simply downloaded again after the next change */
      }
      const res = await loggedFetch(url, { credentials: 'same-origin' });
      if (!res.ok || res.status !== 200) return;
      const blob = await res.blob();
      if (blob.size > 0) {
        learned = blob.size;
        keptSizes.set(key, blob.size);
      }
      if (!blob.type.startsWith('image/') || blob.size === 0 || blob.size > Math.min(maxOneBytes, maxBytes / 2)) return;
      await cacheStore.ready();
      const row: CachedPicture = { key, noteId, file, blob, bytes: blob.size, last: Date.now(), modified };
      versions.set(key, { bytes: blob.size, modified });
      await cacheStore.backend().put('media', row);
      log('debug', 'app', `${noteId}: picture ${file} saved in this browser`, `${Math.max(1, Math.round(blob.size / 1024))} KB`);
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
    versions.delete(key);
    listings.delete(noteId);
    try {
      await cacheStore.ready();
      await cacheStore.backend().del('media', [key]);
    } catch {
      /* ignore */
    }
  },

  /**
   * A picture was replaced by another file with the same name: forget the saved copy and ask the cloud for the fresh one once, so the
   * browser's own cache (which may keep a picture for an hour) does not hand the old one back. Only pictures; other files are never kept.
   */
  async refresh(noteId: string, file: string, url: string): Promise<void> {
    await pictureCache.remove(noteId, file);
    try {
      await loggedFetch(url, { cache: 'reload', credentials: 'same-origin' });
    } catch {
      /* offline or unreachable: the picture loads from the cloud next time it is shown */
    }
  },

  /**
   * The note changed in the cloud: ask once for its files' sizes and times and download again only the saved pictures that are no longer
   * the same file. A picture with no recorded time (an older copy) is downloaded again once. Does nothing when the cloud cannot be asked.
   * Returns how many pictures were downloaded again.
   */
  async refreshChanged(noteId: string, folder: string, bundle?: string, version?: string): Promise<number> {
    const prefix = `${noteId}|`;
    // pictures saved in this session count too, not only those loaded back from the saved copies when a note was opened
    const keys = [...new Set([...urls.keys(), ...versions.keys()])].filter((k) => k.startsWith(prefix));
    if (keys.length === 0) return 0;
    listings.delete(noteId);
    const listed = await listingFor(folder, noteId, bundle);
    if (!listed) return 0;
    let changed = 0;
    for (const key of keys) {
      const file = key.slice(prefix.length);
      const now = listed.get(file);
      if (!now) continue; // not in the list (for example a file sent in parts): left as it is
      const had = versions.get(key);
      const same = !!had && (now.size === null || had.bytes === now.size) && (now.modified === null || had.modified === now.modified);
      if (!same) {
        changed++;
        await pictureCache.refresh(noteId, file, api.mediaUrl(folder, noteId, file, false, bundle, version));
      }
    }
    return changed;
  },

  /** Forget the in-memory links (after "Clear image cache" / "Clear full cache"). Pictures already on screen keep working. */
  forgetMemory() {
    urls.clear();
    sizes.clear();
    keptSizes.clear();
    versions.clear();
    listings.clear();
  },
};

/** URL parts of a picture request to our server, or null for any other URL. */
export function parseMediaUrl(src: string): { folder: string; id: string; file: string; bundle?: string } | null {
  try {
    const here = window.location;
    const u = new URL(src, here.href);
    if (u.pathname !== '/api/notes/media' || u.origin !== here.origin) return null;
    const id = u.searchParams.get('id');
    const file = u.searchParams.get('name');
    if (!id || !file || u.searchParams.get('download') === '1') return null;
    return { folder: u.searchParams.get('folder') ?? '', id, file, bundle: u.searchParams.get('bundle') ?? undefined };
  } catch {
    return null;
  }
}
