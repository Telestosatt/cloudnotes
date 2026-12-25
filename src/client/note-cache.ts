/**
 * The browser's copy of notes you have read or saved: the full note (text with its formatting) and, later, the pictures you
 * actually looked at. Kept in IndexedDB so it survives closing the tab. Two timelines decide what stays:
 *   - notes you OPENED within the last N days (Settings → Index and Cache), and
 *   - notes SAVED within the last N days.
 * A note stays while either applies. A size limit removes the oldest first. Erased on Logout or when another storage is connected.
 * If IndexedDB is unavailable (private window), nothing is cached and everything works as before.
 */
import type { NoteFull } from './api';
import { log } from './app-log';

export interface CachedNote {
  id: string;
  note: NoteFull;
  /** When this note was last opened in this browser (ms), 0 = never (only saved here). */
  opened: number;
  /** When this copy was last written or used (ms); the oldest go first when the size limit is reached. */
  last: number;
  bytes: number;
}

/** A picture you looked at, kept so it shows without asking the cloud again. */
export interface CachedPicture {
  /** `${noteId}|${file}` */
  key: string;
  noteId: string;
  file: string;
  blob: Blob;
  bytes: number;
  last: number;
  /** The file's time as the storage reported it when this copy was saved (missing on older copies or when it could not be asked). */
  modified?: string | null;
}

export interface CachePolicy {
  openedDays: number;
  savedDays: number;
  maxBytes: number;
}

const DB_NAME = 'cloudnotes-cache';
const NOTES = 'notes';
const MEDIA = 'media';
const META = 'meta';
const DAY = 86_400_000;

type StoreName = 'notes' | 'media' | 'meta';
/** Where the copies are kept. IndexedDB normally; plain memory when the browser has none (then the cache lasts until the tab closes). */
export interface Backend {
  get<T>(store: StoreName, key: string): Promise<T | undefined>;
  getAll<T>(store: StoreName): Promise<T[]>;
  /** Every entry whose key starts with `prefix` (keys are strings). */
  getPrefix<T>(store: StoreName, prefix: string): Promise<T[]>;
  put(store: StoreName, value: unknown, key?: string): Promise<void>;
  del(store: StoreName, keys: string[]): Promise<void>;
  clear(stores: StoreName[]): Promise<void>;
}

function idbBackend(): Backend | null {
  if (typeof indexedDB === 'undefined') return null;
  const open = (): Promise<IDBDatabase | null> =>
    new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(NOTES)) db.createObjectStore(NOTES, { keyPath: 'id' });
          if (!db.objectStoreNames.contains(MEDIA)) db.createObjectStore(MEDIA, { keyPath: 'key' });
          if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  const run = async <T>(stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest | void): Promise<T | undefined> => {
    const db = await open();
    if (!db) return undefined;
    try {
      return await new Promise<T | undefined>((resolve) => {
        try {
          const tx = db.transaction(stores, mode);
          const req = work(tx);
          tx.oncomplete = () => resolve(req ? (req.result as T) : undefined);
          tx.onerror = () => resolve(undefined);
          tx.onabort = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      });
    } finally {
      db.close();
    }
  };
  return {
    get: <T,>(store: StoreName, key: string) => run<T>([store], 'readonly', (tx) => tx.objectStore(store).get(key)),
    getAll: async <T,>(store: StoreName) => (await run<T[]>([store], 'readonly', (tx) => tx.objectStore(store).getAll())) ?? [],
    getPrefix: async <T,>(store: StoreName, prefix: string) =>
      (await run<T[]>([store], 'readonly', (tx) => tx.objectStore(store).getAll(IDBKeyRange.bound(prefix, prefix + '\uffff')))) ?? [],
    put: async (store, value, key) => void (await run([store], 'readwrite', (tx) => (key === undefined ? tx.objectStore(store).put(value) : tx.objectStore(store).put(value, key)))),
    del: async (store, keys) => void (await run([store], 'readwrite', (tx) => void keys.forEach((k) => tx.objectStore(store).delete(k)))),
    clear: async (stores) => void (await run(stores, 'readwrite', (tx) => void stores.forEach((s) => tx.objectStore(s).clear()))),
  };
}

function memoryBackend(): Backend {
  const data: Record<StoreName, Map<string, unknown>> = { notes: new Map(), media: new Map(), meta: new Map() };
  const keyOf = (store: StoreName, value: unknown, key?: string) => key ?? String((value as { id?: string; key?: string })[store === 'media' ? 'key' : 'id']);
  return {
    get: async <T,>(store: StoreName, key: string) => data[store].get(key) as T | undefined,
    getAll: async <T,>(store: StoreName) => [...data[store].values()] as T[],
    getPrefix: async <T,>(store: StoreName, prefix: string) => [...data[store].entries()].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v) as T[],
    put: async (store, value, key) => void data[store].set(keyOf(store, value, key), value),
    del: async (store, keys) => void keys.forEach((k) => data[store].delete(k)),
    clear: async (stores) => void stores.forEach((s) => data[s].clear()),
  };
}

let backend: Backend = idbBackend() ?? memoryBackend();
/** For tests: a fresh in-memory backend. */
export const __memoryForTests = (): Backend => memoryBackend();
/** For tests: choose where the copies are kept. */
export const setCacheBackend = (b: Backend) => void (backend = b);

/** Whether a copy may stay: opened recently, or saved (note.updated) recently. */
export function isFresh(e: Pick<CachedNote, 'opened' | 'note'>, p: CachePolicy, now = Date.now()): boolean {
  if (e.opened && now - e.opened < p.openedDays * DAY) return true;
  const saved = Date.parse(e.note.updated);
  return Number.isFinite(saved) && now - saved < p.savedDays * DAY;
}

let profile = '';
let ready: Promise<void> = Promise.resolve();

export const noteCache = {
  /** Says which storage the cache belongs to. A cache made for another storage is erased first. */
  use(key: string): Promise<void> {
    if (key === profile) return ready;
    profile = key;
    ready = (async () => {
      const saved = await backend.get<string>(META, 'profile');
      if (saved !== undefined && saved !== key) await backend.clear([NOTES, MEDIA]);
      if (saved !== key) await backend.put(META, key, 'profile');
    })();
    return ready;
  },

  /** The saved copy of a note, or null (missing or too old for the settings). */
  async get(id: string, policy: CachePolicy): Promise<CachedNote | null> {
    await ready;
    const e = await backend.get<CachedNote>(NOTES, id);
    const fresh = !!e && isFresh(e, policy);
    log('debug', 'app', fresh ? `${id}: a saved copy is in this browser` : e ? `${id}: the saved copy in this browser is too old for the settings` : `${id}: no saved copy in this browser`);
    return fresh ? e! : null;
  },

  /** Stores the note as read from (or saved to) the cloud. `opened` marks it as opened now. */
  async put(note: NoteFull, opts: { opened?: boolean } = {}): Promise<void> {
    await ready;
    if (!note.id) return;
    const old = await backend.get<CachedNote>(NOTES, note.id);
    const now = Date.now();
    const entry: CachedNote = { id: note.id, note, opened: opts.opened ? now : (old?.opened ?? 0), last: now, bytes: JSON.stringify(note).length * 2 };
    await backend.put(NOTES, entry);
    log('debug', 'app', `${note.id}: copy saved in this browser`, `${Math.max(1, Math.round(entry.bytes / 1024))} KB`);
  },

  /** Marks a cached note as opened now (keeps it on the "opened" timeline). */
  async markOpened(id: string): Promise<void> {
    await ready;
    const e = await backend.get<CachedNote>(NOTES, id);
    if (e) await backend.put(NOTES, { ...e, opened: Date.now(), last: Date.now() });
  },

  async remove(id: string): Promise<void> {
    await ready;
    log('debug', 'app', `${id}: copy removed from this browser`);
    await backend.del(NOTES, [id]);
  },

  /**
   * Removes copies that are no longer fresh, then (while over the size limit) whole notes with their pictures, oldest first.
   * Pictures of a note that is no longer cached go too. Returns what is left.
   */
  async prune(policy: CachePolicy): Promise<{ notes: number; images: number; bytes: number }> {
    await ready;
    const all = await backend.getAll<CachedNote>(NOTES);
    const pics = await backend.getAll<CachedPicture>(MEDIA);
    const keep = new Map(all.filter((e) => isFresh(e, policy)).map((e) => [e.id, e]));
    const dropNotes = all.filter((e) => !keep.has(e.id)).map((e) => e.id);
    const picBytes = new Map<string, number>();
    const dropPics: string[] = [];
    for (const m of pics) {
      if (keep.has(m.noteId)) picBytes.set(m.noteId, (picBytes.get(m.noteId) ?? 0) + m.bytes);
      else dropPics.push(m.key);
    }
    let total = [...keep.values()].reduce((n, e) => n + e.bytes + (picBytes.get(e.id) ?? 0), 0);
    const oldestFirst = [...keep.values()].sort((a, b) => a.last - b.last);
    while (total > policy.maxBytes && oldestFirst.length) {
      const e = oldestFirst.shift()!;
      total -= e.bytes + (picBytes.get(e.id) ?? 0);
      keep.delete(e.id);
      dropNotes.push(e.id);
      for (const m of pics) if (m.noteId === e.id) dropPics.push(m.key);
    }
    if (dropNotes.length) await backend.del(NOTES, dropNotes);
    if (dropPics.length) await backend.del(MEDIA, dropPics);
    const gone = new Set(dropPics);
    return { notes: keep.size, images: pics.filter((m) => !gone.has(m.key)).length, bytes: total };
  },

  async stats(): Promise<{ notes: number; images: number; imageBytes: number; bytes: number }> {
    await ready;
    const all = await backend.getAll<CachedNote>(NOTES);
    const pics = await backend.getAll<CachedPicture>(MEDIA);
    const imageBytes = pics.reduce((n, m) => n + m.bytes, 0);
    return { notes: all.length, images: pics.length, imageBytes, bytes: all.reduce((n, e) => n + e.bytes, 0) + imageBytes };
  },

  /** Erases the saved pictures only ("Clear image cache"). */
  async clearImages(): Promise<void> {
    await ready;
    await backend.clear([MEDIA]);
  },

  /** Erases everything (another storage, "Clear full cache"). */
  async clear(): Promise<void> {
    await ready;
    await backend.clear([NOTES, MEDIA]);
  },
};

/** Erases the cache without knowing which storage it was for (Logout). */
export async function wipeNoteCache(): Promise<void> {
  profile = '';
  ready = Promise.resolve();
  await backend.clear([NOTES, MEDIA, META]);
}

/** For the picture cache, which keeps its pictures in the same database. */
export const cacheStore = {
  ready: () => ready,
  backend: () => backend,
};
