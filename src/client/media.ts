import { DEFAULT_LIMITS, mediaFilesIn, type MediaLimits } from '../shared/media';
import { loggedFetch } from './app-log';

/**
 * Media files (voice recordings) that were added in this editing session.
 *
 * A new recording stays here, playable from memory, until the note is saved; Save then uploads exactly the
 * files that are still in the note and have not been uploaded yet. Files that were already in the note's
 * media/ folder are never in this store, so they are never uploaded again.
 */
interface Item {
  blob: Blob;
  url: string;
  uploaded: boolean;
  /** The name is fixed (it was chosen from the caption, or an upload has started), so the caption no longer decides it. */
  locked: boolean;
}

const items = new Map<string, Item>();
/** Files that the Save in progress is uploading (or has uploaded): they cannot be removed from the note until that Save ends. */
let held = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
const bump = () => {
  version++;
  listeners.forEach((f) => f());
};

export const mediaStore = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
  getVersion: () => version,
  /** Asks the attachment blocks in the editor to redraw (their editable state changed) without touching any data. */
  repaint: () => listeners.forEach((f) => f()),

  add(file: string, blob: Blob) {
    const old = items.get(file);
    if (old) URL.revokeObjectURL(old.url);
    items.set(file, { blob, url: URL.createObjectURL(blob), uploaded: false, locked: false });
    bump();
  },
  /** Address to play a file from while it only exists in this browser (or was just uploaded), else null. */
  urlFor: (file: string): string | null => items.get(file)?.url ?? null,
  isPending: (file: string) => items.get(file)?.uploaded === false,
  /** A new file whose name is still decided by its caption (it has not been uploaded and no name was fixed yet). */
  isRenamable: (file: string) => {
    const it = items.get(file);
    return !!it && !it.uploaded && !it.locked;
  },
  /** Gives new files their final names (old -> new) and fixes them; the browser's copy stays the same. */
  renameAll(map: ReadonlyMap<string, string>) {
    const moved: [string, string, Item][] = [];
    for (const [from, to] of map) {
      const it = items.get(from);
      if (it && !it.uploaded && !it.locked) moved.push([from, to, it]);
    }
    for (const [from] of moved) items.delete(from);
    for (const [, to, it] of moved) items.set(to, { ...it, locked: true });
    if (moved.length) bump();
  },
  /** From now on the names of these new files stay as they are (an upload is starting). */
  lock(files: string[]) {
    for (const f of files) {
      const it = items.get(f);
      if (it) it.locked = true;
    }
  },
  /** The browser's own copy of a file (a new recording, or one just uploaded), else null. */
  blobFor: (file: string): Blob | null => items.get(file)?.blob ?? null,
  /** Size of a file that is held in this browser, else null. */
  localSize: (file: string): number | null => items.get(file)?.blob.size ?? null,
  /** Files in `body` that still have to be uploaded. */
  pendingFor(body: string): { file: string; blob: Blob }[] {
    const out: { file: string; blob: Blob }[] = [];
    for (const file of mediaFilesIn(body)) {
      const it = items.get(file);
      if (it && !it.uploaded) out.push({ file, blob: it.blob });
    }
    return out;
  },
  /** A Save is starting with these files: from now on they stay in the note until it ends (the Save works from a copy of the note). */
  hold(files: string[]) {
    held = new Set(files);
    if (held.size) bump();
  },
  /** The Save ended (done, failed or cancelled). */
  release() {
    if (held.size === 0) return;
    held = new Set();
    bump();
  },
  isHeld: (file: string) => held.has(file),
  heldFiles: (): string[] => [...held],
  markUploaded(file: string) {
    const it = items.get(file);
    if (it) {
      it.uploaded = true;
      bump();
    }
  },
  /** Forgets recordings that were never uploaded (Discard / Reload). */
  dropPending() {
    let changed = false;
    for (const [k, it] of items) {
      if (!it.uploaded) {
        URL.revokeObjectURL(it.url);
        items.delete(k);
        changed = true;
      }
    }
    if (changed) bump();
  },
  /**
   * Forgets this browser's own copies of files that were already uploaded. They are kept after a Save so the file shows at once, but when the
   * cloud's note is newer (something was changed somewhere else) the cloud's files must win: a file may have been replaced under the same name.
   */
  dropUploaded() {
    let changed = false;
    for (const [k, it] of items) {
      if (it.uploaded) {
        URL.revokeObjectURL(it.url);
        items.delete(k);
        changed = true;
      }
    }
    if (changed) bump();
  },
  /** Tells the views that show files to read their addresses again (a saved picture was replaced by a fresh download). */
  refreshViews() {
    bump();
  },
  /** Forgets everything (another note is opened). */
  clear() {
    if (items.size === 0) return;
    for (const it of items.values()) URL.revokeObjectURL(it.url);
    items.clear();
    bump();
  },
};

const remoteSizes = new Map<string, Promise<number | null>>();
/** Size of a file that is already in the cloud storage, learned from a one-byte range request (nothing is downloaded). */
export function remoteSize(url: string): Promise<number | null> {
  let p = remoteSizes.get(url);
  if (!p) {
    p = (async () => {
      try {
        const res = await loggedFetch(url, { headers: { Range: 'bytes=0-0' }, credentials: 'same-origin' });
        const total = /\/(\d+)$/.exec(res.headers.get('Content-Range') ?? '')?.[1];
        const len = res.headers.get('Content-Length');
        await res.body?.cancel().catch(() => undefined);
        if (total) return Number(total);
        return res.status === 200 && len ? Number(len) : null;
      } catch {
        return null;
      }
    })();
    remoteSizes.set(url, p);
  }
  return p;
}

// What the server accepts per request (it differs between the Cloudflare free plan and a server of your own).
let limits: MediaLimits = DEFAULT_LIMITS;
export const getMediaLimits = (): MediaLimits => limits;
export async function loadMediaLimits(): Promise<void> {
  try {
    const res = await loggedFetch('/api/media/limits', { credentials: 'same-origin' });
    if (!res.ok) return;
    const v = (await res.json()) as Partial<MediaLimits>;
    if (Number.isFinite(v.maxRequestBytes) && Number.isFinite(v.maxParts)) limits = { maxRequestBytes: Number(v.maxRequestBytes), maxParts: Number(v.maxParts) };
  } catch {
    /* keep the defaults */
  }
}
