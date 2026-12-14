/**
 * A copy of a recording in progress, kept in this browser (IndexedDB) second by second, so a closed tab, a browser
 * crash or a laptop that runs out of battery does not lose it. The copy is removed once the recording is added to
 * the note, discarded or cancelled.
 *
 * A recording that is still going on in another tab is not "unfinished": while a tab records it holds a Web Lock
 * named after the recording, which the browser releases by itself when that tab goes away.
 */

export interface RecSession {
  id: string;
  /** When recording started (ms). */
  started: number;
  /** Last time a piece was saved (ms). */
  updated: number;
  mime: string;
  ext: string;
  seconds: number;
  bytes: number;
  /** The note it was recorded in (for the message only). */
  note: string;
}

const DB = 'cloudnotes-rec';
const SESSIONS = 'sessions';
const CHUNKS = 'chunks';
let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((ok, fail) => {
    if (typeof indexedDB === 'undefined') return fail(new Error('no IndexedDB'));
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains(SESSIONS)) d.createObjectStore(SESSIONS, { keyPath: 'id' });
      if (!d.objectStoreNames.contains(CHUNKS)) d.createObjectStore(CHUNKS);
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error ?? new Error('IndexedDB'));
  });
  dbp.catch(() => {
    dbp = null;
  });
  return dbp;
}

const done = (t: IDBTransaction) =>
  new Promise<void>((ok, fail) => {
    t.oncomplete = () => ok();
    t.onerror = () => fail(t.error ?? new Error('IndexedDB'));
    t.onabort = () => fail(t.error ?? new Error('IndexedDB'));
  });
const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((ok, fail) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error ?? new Error('IndexedDB'));
  });

const lockName = (id: string) => `cn-rec-${id}`;
const held = new Map<string, () => void>();

type Locks = { request: (name: string, cb: () => Promise<void>) => Promise<void>; query: () => Promise<{ held?: { name?: string }[] }> };
const locks = (): Locks | null => ((typeof navigator !== 'undefined' && (navigator as unknown as { locks?: Locks }).locks) || null);

/** Marks the recording as "in use by this tab" until `release`. */
function hold(id: string) {
  const l = locks();
  if (!l || held.has(id)) return;
  let release: () => void = () => undefined;
  const p = new Promise<void>((r) => {
    release = r;
  });
  held.set(id, release);
  void l.request(lockName(id), () => p).catch(() => undefined);
}
function letGo(id: string) {
  held.get(id)?.();
  held.delete(id);
}

export const recBackup = {
  async start(s: RecSession): Promise<void> {
    hold(s.id);
    try {
      const t = (await db()).transaction(SESSIONS, 'readwrite');
      t.objectStore(SESSIONS).put(s);
      await done(t);
    } catch {
      /* no copy in this browser: recording still works */
    }
  },

  /** Saves one piece (they arrive about once a second) and the length so far. */
  async add(id: string, seq: number, blob: Blob, seconds: number, bytes: number): Promise<void> {
    try {
      const t = (await db()).transaction([SESSIONS, CHUNKS], 'readwrite');
      t.objectStore(CHUNKS).put(blob, `${id}|${String(seq).padStart(7, '0')}`);
      const ss = t.objectStore(SESSIONS);
      const cur = await req(ss.get(id) as IDBRequest<RecSession | undefined>);
      if (cur) ss.put({ ...cur, seconds, bytes, updated: Date.now() });
      await done(t);
    } catch {
      /* best effort */
    }
  },

  /** The copy is no longer needed (added to the note, discarded or cancelled). */
  async remove(id: string): Promise<void> {
    letGo(id);
    try {
      const t = (await db()).transaction([SESSIONS, CHUNKS], 'readwrite');
      t.objectStore(SESSIONS).delete(id);
      t.objectStore(CHUNKS).delete(IDBKeyRange.bound(`${id}|`, `${id}|￿`));
      await done(t);
    } catch {
      /* ignore */
    }
  },

  /** Recordings left behind by a tab that is gone (oldest first). */
  async unfinished(): Promise<RecSession[]> {
    try {
      const t = (await db()).transaction(SESSIONS, 'readonly');
      const all = await req(t.objectStore(SESSIONS).getAll() as IDBRequest<RecSession[]>);
      const l = locks();
      let busy = new Set<string>();
      if (l) busy = new Set(((await l.query()).held ?? []).map((h) => h.name ?? ''));
      const stale = (s: RecSession) => (l ? !busy.has(lockName(s.id)) : Date.now() - s.updated > 30_000) && !held.has(s.id);
      return all.filter((s) => stale(s) && s.bytes > 0).sort((a, b) => a.started - b.started);
    } catch {
      return [];
    }
  },

  /** The recording put back together from its pieces; it is now held by this tab. */
  async load(id: string): Promise<{ session: RecSession; blob: Blob } | null> {
    try {
      const t = (await db()).transaction([SESSIONS, CHUNKS], 'readonly');
      const session = await req(t.objectStore(SESSIONS).get(id) as IDBRequest<RecSession | undefined>);
      const parts = await req(t.objectStore(CHUNKS).getAll(IDBKeyRange.bound(`${id}|`, `${id}|￿`)) as IDBRequest<Blob[]>);
      if (!session || parts.length === 0) return null;
      hold(id);
      return { session, blob: new Blob(parts, { type: session.mime }) };
    } catch {
      return null;
    }
  },
};
