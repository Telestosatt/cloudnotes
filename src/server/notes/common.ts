import { HttpError } from '../env';
import type { Storage, StorageEntry } from '../storage/types';

/** Shared names, limits, types and small helpers of the notes code (nothing here knows which cloud is used). */

export const TRASH = '_Trash';
export const CONFIG_FILE = '.cloudnotes.json';
export const BOOKMARKS_CONFIG_FILE = '.cloudnotes.bookmarks.json';
export const ENRICH_LIMIT = 40; // notes per list request whose note.md is read (keeps us under subrequest limits)


export const ID_RE = /^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,12}$/;
/** The Markdown file inside a .note folder is named after the note ID (NT-1001.md) and never renamed, so it is easy to tell apart in the cloud storage. */
export const noteFile = (id: string) => `${id}.md`;
export const BUNDLE_RE = /^([A-Za-z][A-Za-z0-9]{0,9}-\d{1,12})_(.+)\.note$/;
export const PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,9}-$/;

export const te = new TextEncoder();
export const bad = (m: string) => new HttpError(400, m);
export const conflict = (m: string, extra: Record<string, unknown> = {}) => new HttpError(409, m, extra);
export const lower = (s: string) => s.normalize('NFC').toLowerCase();
export const stamp = () => new Date().toISOString().replace(/\D/g, '').slice(0, 14);

export interface FolderNode {
  name: string;
  path: string;
}
export interface NoteSummary {
  id: string;
  title: string;
  folder: string;
  created: string;
  updated: string;
  starred: boolean;
  snippet: string;
  /** Only for notes inside _Trash: when they were deleted. */
  trashed?: string;
}
export type TitleAlign = 'left' | 'center' | 'right';
export interface NoteFull extends Omit<NoteSummary, 'snippet'> {
  body: string;
  /** Name of the note's .note folder. The browser sends it back with picture requests so the server need not list the folder first. */
  bundle?: string;
  /** Where the title sits in the editor and in PDF exports. Missing = left. */
  titleAlign?: TitleAlign;
  /** The note's text plus all its media files, in bytes, as of the last save. Missing = not worked out yet for this note. */
  size?: number;
  /** The part of `size` that is media files. */
  mediaBytes?: number;
}
export interface NotePatch {
  title?: string;
  body?: string;
  starred?: boolean;
  titleAlign?: TitleAlign;
  /** Media files were added in this save: the media folder is counted again. */
  mediaChanged?: boolean;
  /** Media files that are about to be deleted (after this save): left out of the count. */
  removedMedia?: string[];
}
export interface NotesConfig {
  version: 1;
  idPrefix: string;
  nextNumber: number;
}
/** Not yet used to allocate real bookmarks (go-live for that is a separate milestone) — this is just the settings-backed prefix/counter, mirroring NotesConfig, so nothing about the bookmark ID format is hardcoded ahead of time. */
export interface BookmarksConfig {
  version: 1;
  idPrefix: string;
  nextNumber: number;
}

/** Rename within one parent. Case-only renames go through a temporary name (many servers are case-insensitive). */
export async function renameEntry(p: Storage, parent: string[], oldName: string, newName: string, dir: boolean) {
  if (oldName === newName) return;
  if (lower(oldName) === lower(newName)) {
    const tmp = `.cn-tmp-${Date.now().toString(36)}`;
    await p.move([...parent, oldName], [...parent, tmp], dir);
    try {
      await p.move([...parent, tmp], [...parent, newName], dir);
    } catch (e) {
      await p.move([...parent, tmp], [...parent, oldName], dir).catch(() => undefined);
      throw e;
    }
    return;
  }
  await p.move([...parent, oldName], [...parent, newName], dir);
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}


/** Makes sure the notes base folder exists (checked once, then remembered). */
export const ensureBase = (p: Storage): Promise<void> => p.ensureReady();

export async function requireFolder(p: Storage, segs: string[], what = 'Folder'): Promise<StorageEntry[]> {
  let kids = await p.list(segs);
  if (!kids && segs.length === 0) {
    await p.ensureReady(true);
    kids = await p.list(segs);
  }
  if (!kids) throw new HttpError(404, `${what} not found. It may have been moved or deleted. Refresh the folder tree.`);
  return kids;
}

// The file inside a trashed folder that remembers where it came from.
export const TRASH_MARK = '.trashed.json';
export interface TrashMark {
  from: string;
  at: string;
}
