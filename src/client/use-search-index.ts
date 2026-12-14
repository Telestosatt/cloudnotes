/**
 * The search index in the browser: loads the saved copy at once, brings it up to date with the storage in the
 * background (only notes that changed are read again), and keeps it current as notes are opened, saved, starred,
 * moved or trashed. Only text is kept, never pictures or files.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type IndexNote, type IndexedNote, type NoteFull } from './api';
import { indexBytes, loadIndex, profileKey, saveIndex, wipeIndex, type IndexRecord } from './note-index';
import { indexTexts, type SearchRecord } from '../shared/search';

/** "9 notes and 23 bookmarks" — how much the search index holds, for the status lines. */
export const indexedText = (s: Pick<IndexStatus, 'count' | 'bookmarks'>) =>
  `${s.count} ${s.count === 1 ? 'note' : 'notes'} and ${s.bookmarks} ${s.bookmarks === 1 ? 'bookmark' : 'bookmarks'}`;

export interface IndexStatus {
  phase: 'loading' | 'idle' | 'syncing' | 'error';
  /** Notes handled / to handle in the running sync. */
  done: number;
  total: number;
  count: number;
  /** Bookmarks in the indexed notes. */
  bookmarks: number;
  bytes: number;
  /** ms, 0 = never */
  syncedAt: number;
  /** True once the saved copy has been read (even when it was empty). */
  hydrated: boolean;
}

/** How many of the oldest records are read again in every sync, so edits made outside the app are noticed. */
const VERIFY_PER_SYNC = 20;
const CHUNK = 12;

const toRecord = (n: IndexedNote, stamp: string): IndexRecord => ({
  id: n.id,
  title: n.title,
  folder: n.folder,
  created: n.created,
  updated: n.updated,
  starred: n.starred,
  ...indexTexts(n.body),
  ...(n.textBytes !== undefined ? { textBytes: n.textBytes } : {}),
  ...(n.mediaBytes !== undefined ? { mediaBytes: n.mediaBytes } : {}),
  stamp,
  checked: Date.now(),
});

export interface SearchIndexApi {
  status: IndexStatus;
  records: SearchRecord[];
  /** Brings the index up to date. `crawl` lists the notes on the storage (title, folder, modified). `rebuild` reads everything again. */
  sync: (crawl: () => Promise<Record<string, IndexNote>>, opts?: { rebuild?: boolean }) => Promise<void>;
  /** A note was opened, saved or created: its record is replaced. */
  upsert: (note: NoteFull) => void;
  patch: (id: string, change: Partial<Pick<IndexRecord, 'starred' | 'folder' | 'title' | 'textBytes' | 'mediaBytes'>>) => void;
  /** Moves records when a folder is renamed or moved (`to` null = deleted). */
  remapFolder: (remap: (folder: string) => string | null) => void;
  remove: (id: string) => void;
  /** Erases the saved copy (Logout). */
  wipe: () => Promise<void>;
}

export function useSearchIndex(status: { id?: string; name?: string; baseFolder?: string }, onUnauthorized: () => void): SearchIndexApi {
  const profile = profileKey(status);
  const map = useRef(new Map<string, IndexRecord>());
  const [version, setVersion] = useState(0);
  const [st, setSt] = useState<IndexStatus>({ phase: 'loading', done: 0, total: 0, count: 0, bookmarks: 0, bytes: 0, syncedAt: 0, hydrated: false });
  const syncedAt = useRef(0);
  const busy = useRef(false);
  const dirty = useRef<{ put: Set<string>; remove: Set<string> }>({ put: new Set(), remove: new Set() });
  const flushTimer = useRef(0);
  const alive = useRef(true);

  const bump = useCallback(() => {
    setVersion((v) => v + 1);
    let bookmarks = 0;
    for (const r of map.current.values()) bookmarks += r.bookmarks?.length ?? 0;
    setSt((s) => ({ ...s, count: map.current.size, bookmarks, bytes: indexBytes(map.current.values()) }));
  }, []);

  const flush = useCallback(() => {
    window.clearTimeout(flushTimer.current);
    const { put, remove } = dirty.current;
    if (put.size === 0 && remove.size === 0) return Promise.resolve();
    dirty.current = { put: new Set(), remove: new Set() };
    const recs = [...put].map((id) => map.current.get(id)).filter((r): r is IndexRecord => !!r);
    return saveIndex({ put: recs, remove: [...remove], meta: { profile, syncedAt: syncedAt.current } });
  }, [profile]);
  const later = useCallback(() => {
    window.clearTimeout(flushTimer.current);
    flushTimer.current = window.setTimeout(() => void flush(), 800);
  }, [flush]);

  // Load the saved copy; it belongs to the storage that is connected right now (another storage's copy is erased).
  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    map.current = new Map();
    setSt((s) => ({ ...s, phase: 'loading', hydrated: false, count: 0, bookmarks: 0, bytes: 0 }));
    void loadIndex(profile).then(({ meta, records }) => {
      if (cancelled) return;
      for (const r of records) map.current.set(r.id, r);
      syncedAt.current = meta?.syncedAt ?? 0;
      setSt((s) => ({ ...s, phase: s.phase === 'syncing' ? 'syncing' : 'idle', hydrated: true, syncedAt: syncedAt.current }));
      bump();
    });
    return () => {
      cancelled = true;
      alive.current = false;
      void flush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  const sync = useCallback<SearchIndexApi['sync']>(
    async (crawl, opts = {}) => {
      if (busy.current) return;
      busy.current = true;
      setSt((s) => ({ ...s, phase: 'syncing', done: 0, total: 0 }));
      try {
        const found = await crawl();
        if (!alive.current) return;
        const have = map.current;
        if (opts.rebuild) {
          have.clear();
          dirty.current = { put: new Set(), remove: new Set() };
          await wipeIndex();
        }
        const stampOf = (n: IndexNote) => n.modified ?? '';
        const todo: IndexNote[] = [];
        const queued = new Set<string>();
        for (const n of Object.values(found)) {
          const r = have.get(n.id);
          // records saved before bookmarks (or sizes) were indexed lack them: read those notes once more
          if (!r || r.stamp !== stampOf(n) || r.folder !== n.folder || r.title !== n.title || r.bookmarks === undefined || r.textBytes === undefined) {
            todo.push(n);
            queued.add(n.id);
          }
        }
        // Rolling re-check of the records that were read longest ago.
        if (!opts.rebuild) {
          const old = [...have.values()]
            .filter((r) => !queued.has(r.id) && found[r.id])
            .sort((a, b) => a.checked - b.checked)
            .slice(0, VERIFY_PER_SYNC);
          for (const r of old) todo.push(found[r.id]!);
        }
        // Notes that are gone from the storage.
        for (const id of [...have.keys()]) {
          if (!found[id]) {
            have.delete(id);
            dirty.current.remove.add(id);
          }
        }
        setSt((s) => ({ ...s, total: todo.length, done: 0 }));
        let done = 0;
        const chunks: IndexNote[][] = [];
        for (let i = 0; i < todo.length; i += CHUNK) chunks.push(todo.slice(i, i + CHUNK));
        const worker = async () => {
          for (;;) {
            const chunk = chunks.shift();
            if (!chunk || !alive.current) return;
            const res = await api.indexNotes(chunk.map((n) => ({ id: n.id, folder: n.folder })));
            const byId = new Map(chunk.map((n) => [n.id, n]));
            const gotIds = new Set<string>();
            for (const n of res.notes) {
              gotIds.add(n.id);
              have.set(n.id, toRecord(n, stampOf(byId.get(n.id) ?? ({} as IndexNote))));
              dirty.current.put.add(n.id);
            }
            done += chunk.length;
            setSt((s) => ({ ...s, done }));
            bump();
            void flush();
          }
        };
        await Promise.all([worker(), worker()]);
        if (!alive.current) return;
        syncedAt.current = Date.now();
        await saveIndex({ meta: { profile, syncedAt: syncedAt.current }, remove: [...dirty.current.remove] });
        dirty.current.remove.clear();
        await flush();
        setSt((s) => ({ ...s, phase: 'idle', syncedAt: syncedAt.current }));
        bump();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) onUnauthorized();
        setSt((s) => ({ ...s, phase: 'error' }));
      } finally {
        busy.current = false;
      }
    },
    [profile, bump, flush, onUnauthorized],
  );

  const upsert = useCallback<SearchIndexApi['upsert']>(
    (note) => {
      const prev = map.current.get(note.id);
      map.current.set(note.id, {
        id: note.id,
        title: note.title,
        folder: note.folder,
        created: note.created,
        updated: note.updated,
        starred: note.starred,
        ...indexTexts(note.body),
        // a note answered with its size has both parts; without it the text is estimated and the media stays "not counted"
        textBytes: typeof note.size === 'number' ? note.size - (note.mediaBytes ?? 0) : new TextEncoder().encode(note.body).length + 150,
        ...(typeof note.mediaBytes === 'number' ? { mediaBytes: note.mediaBytes } : {}),
        stamp: prev?.stamp ?? '',
        checked: Date.now(),
      });
      dirty.current.put.add(note.id);
      bump();
      later();
    },
    [bump, later],
  );

  const patch = useCallback<SearchIndexApi['patch']>(
    (id, change) => {
      const r = map.current.get(id);
      if (!r) return;
      map.current.set(id, { ...r, ...change });
      dirty.current.put.add(id);
      bump();
      later();
    },
    [bump, later],
  );

  const remapFolder = useCallback<SearchIndexApi['remapFolder']>(
    (remap) => {
      for (const r of [...map.current.values()]) {
        const f = remap(r.folder);
        if (f === null) {
          map.current.delete(r.id);
          dirty.current.remove.add(r.id);
        } else if (f !== r.folder) {
          map.current.set(r.id, { ...r, folder: f, stamp: '' });
          dirty.current.put.add(r.id);
        }
      }
      bump();
      later();
    },
    [bump, later],
  );

  const remove = useCallback<SearchIndexApi['remove']>(
    (id) => {
      if (!map.current.delete(id)) return;
      dirty.current.remove.add(id);
      bump();
      later();
    },
    [bump, later],
  );

  const wipe = useCallback(async () => {
    window.clearTimeout(flushTimer.current);
    dirty.current = { put: new Set(), remove: new Set() };
    map.current = new Map();
    syncedAt.current = 0;
    await wipeIndex();
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const records = useMemo<SearchRecord[]>(() => [...map.current.values()], [version]);
  return { status: st, records, sync, upsert, patch, remapFolder, remove, wipe };
}
