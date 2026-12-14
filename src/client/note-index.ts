/**
 * The browser's copy of the search index: one small record per note (title, folder, dates, star, plain text, captions).
 * Text only, never pictures or files. It is kept in IndexedDB, so it survives closing the tab or the browser, and is
 * wiped on Logout or when another storage is connected. If IndexedDB is unavailable the index lives in memory only.
 */
import type { SearchRecord } from '../shared/search';

/** A search record plus what the sync needs to know about it. */
export interface IndexRecord extends SearchRecord {
  /** The note folder's "modified" time on the storage when it was last read; a change means the note should be read again. */
  stamp: string;
  /** When the note was last read from the storage (ms). Old ones are re-checked first. */
  checked: number;
}

export interface IndexMeta {
  /** Which storage this index belongs to. */
  profile: string;
  /** When the index was last brought up to date (ms), 0 = never. */
  syncedAt: number;
}

const DB_NAME = 'cloudnotes-index';
const NOTES = 'notes';
const META = 'meta';

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(NOTES)) db.createObjectStore(NOTES, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function run<T>(db: IDBDatabase | null, stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest | void): Promise<T | undefined> {
  return new Promise((resolve) => {
    if (!db) return resolve(undefined);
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
}

export interface LoadedIndex {
  meta: IndexMeta | null;
  records: IndexRecord[];
}

/** Reads the saved index. If it belongs to another storage, it is erased and an empty one is returned. */
export async function loadIndex(profile: string): Promise<LoadedIndex> {
  const db = await open();
  try {
    const meta = (await run<IndexMeta>(db, [META], 'readonly', (tx) => tx.objectStore(META).get('meta'))) ?? null;
    if (meta && meta.profile !== profile) {
      await clearIndex(db);
      return { meta: null, records: [] };
    }
    const records = (await run<IndexRecord[]>(db, [NOTES], 'readonly', (tx) => tx.objectStore(NOTES).getAll())) ?? [];
    return { meta, records };
  } finally {
    db?.close();
  }
}

async function clearIndex(db: IDBDatabase | null) {
  await run(db, [NOTES, META], 'readwrite', (tx) => {
    tx.objectStore(NOTES).clear();
    tx.objectStore(META).clear();
  });
}

/** Writes changes: records to add or replace, ids to remove, and the meta line. */
export async function saveIndex(change: { put?: IndexRecord[]; remove?: string[]; meta?: IndexMeta }): Promise<void> {
  const db = await open();
  try {
    await run(db, [NOTES, META], 'readwrite', (tx) => {
      const store = tx.objectStore(NOTES);
      for (const r of change.put ?? []) store.put(r);
      for (const id of change.remove ?? []) store.delete(id);
      if (change.meta) tx.objectStore(META).put(change.meta, 'meta');
    });
  } finally {
    db?.close();
  }
}

/** Erases the whole index (Logout, storage change, "Rebuild from scratch"). */
export async function wipeIndex(): Promise<void> {
  const db = await open();
  try {
    await clearIndex(db);
  } finally {
    db?.close();
  }
}

/** Rough size of the index in bytes (the text it holds). */
export function indexBytes(records: Iterable<IndexRecord>): number {
  let n = 0;
  for (const r of records) n += r.text.length + r.title.length + r.id.length + r.captions.reduce((a, c) => a + c.length, 0) + 120;
  return n;
}

/** The storage this index belongs to: the connection's ID, or name + base folder for older connections. */
export const profileKey = (s: { id?: string; name?: string; baseFolder?: string }) => s.id || `${s.name ?? ''}|${s.baseFolder ?? ''}`;
