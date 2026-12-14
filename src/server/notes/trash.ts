import { HttpError } from '../env';
import { cleanSegments } from '../storage/path';
import type { Storage } from '../storage/types';
import { BUNDLE_RE, NoteFull, NoteSummary, TRASH, TRASH_MARK, TrashMark, bad, lower, mapLimit, noteFile, requireFolder } from './common';
import { Meta, parseNote, serializeNote } from './frontmatter';
import { bundleName, fileTitle, findBundle, isVisibleFolder, noteTitleKeys } from './names';
import { getNote, summariseNotes } from './notes';

/** The trash: list, restore, delete for good, empty. */


export interface TrashFolder {
  /** The folder's name inside _Trash (may carry a time stamp when the name was already taken). */
  name: string;
  /** Path relative to _Trash. */
  path: string;
  /** What to show: the original folder name. */
  label: string;
  /** Original path, when known. */
  from: string | null;
  deleted: string;
}

/** Validates a path relative to _Trash ('' is the trash itself) and returns it as full segments. */
export function trashSegs(raw: unknown): string[] {
  const segs = cleanSegments(typeof raw === 'string' ? raw : '', 'Trash path');
  for (const s of segs) if (s.startsWith('.')) throw bad('Invalid trash path.');
  return [TRASH, ...segs];
}

export async function readMark(p: Storage, folder: string[]): Promise<TrashMark | null> {
  try {
    const raw = await p.readText([...folder, TRASH_MARK]);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<TrashMark>;
    return typeof v.from === 'string' && typeof v.at === 'string' ? { from: v.from, at: v.at } : null;
  } catch {
    return null;
  }
}

export const unstamp = (name: string) => name.replace(/ \(\d{14}\)$/, '');

/** One level of the trash: deleted folders and deleted notes. `rel` is relative to _Trash. */
export async function listTrash(p: Storage, rel: string[]): Promise<{ path: string; folders: TrashFolder[]; notes: NoteSummary[] }> {
  const segs = [TRASH, ...rel];
  const kids = await p.list(segs);
  if (!kids) {
    if (rel.length === 0) return { path: '', folders: [], notes: [] };
    throw new HttpError(404, 'That item is no longer in the trash. Refresh the trash.');
  }
  const dirs = kids.filter((k) => k.isDir && !k.name.startsWith('.') && !BUNDLE_RE.test(k.name));
  const folders = await mapLimit(dirs, 6, async (k): Promise<TrashFolder> => {
    const mark = rel.length === 0 ? await readMark(p, [...segs, k.name]) : null;
    const from = mark?.from ?? null;
    return {
      name: k.name,
      path: [...rel, k.name].join('/'),
      label: from ? from.split('/').pop() || k.name : unstamp(k.name),
      from,
      deleted: mark?.at ?? k.modified ?? '',
    };
  });
  folders.sort((a, b) => b.deleted.localeCompare(a.deleted));
  const { notes } = await summariseNotes(p, segs, kids);
  notes.sort((a, b) => (b.trashed ?? b.updated).localeCompare(a.trashed ?? a.updated));
  return { path: rel.join('/'), folders, notes };
}

/** Creates every missing folder along `segs`. */
export async function mkdirp(p: Storage, segs: string[]): Promise<void> {
  for (let i = 1; i <= segs.length; i++) {
    const part = segs.slice(0, i);
    if (!(await p.list(part))) await p.makeDir(part);
  }
}

/** Puts a deleted note back where it came from (recreating the folder if needed). */
export async function restoreTrashedNote(p: Storage, rel: string[], id: string): Promise<NoteFull> {
  const segs = [TRASH, ...rel];
  const kids = await requireFolder(p, segs, 'Trash item');
  const bundle = findBundle(kids, id);
  if (!bundle) throw new HttpError(404, 'Note not found in the trash. Refresh the trash.');
  const m = BUNDLE_RE.exec(bundle.name)!;
  const text = await p.readText([...segs, bundle.name, noteFile(id)]);
  const parsed = text ? parseNote(text) : { meta: {} as Meta, body: '' };
  const meta = parsed.meta;

  let origin: string;
  if (rel.length === 0) {
    origin = typeof meta.trashedFrom === 'string' ? meta.trashedFrom : typeof meta.folder === 'string' ? meta.folder : '';
  } else {
    const mark = await readMark(p, [TRASH, rel[0]]);
    origin = [...(mark ? mark.from.split('/').filter(Boolean) : []), ...rel.slice(1)].join('/');
  }
  const dest = origin.split('/').filter(Boolean);
  for (const seg of dest) if (!isVisibleFolder(seg)) throw bad('This note cannot be restored: its original folder path is invalid.');
  await mkdirp(p, dest);

  const taken = noteTitleKeys(await requireFolder(p, dest, 'Destination folder'));
  let title = typeof meta.title === 'string' && meta.title ? meta.title : m[2];
  if (taken.has(lower(fileTitle(title)))) {
    const base = title;
    title = `${base} (restored)`;
    for (let n = 2; taken.has(lower(fileTitle(title))); n++) title = `${base} (restored ${n})`;
  }
  const newName = bundleName(id, title);
  await p.move([...segs, bundle.name], [...dest, newName], true);
  try {
    delete meta.trashed;
    delete meta.trashedFrom;
    meta.title = title;
    meta.folder = dest.join('/');
    await p.writeText([...dest, newName, noteFile(id)], serializeNote(meta, parsed.body));
  } catch {
    /* best effort: the note is already back */
  }
  return getNote(p, dest, id);
}

/** Moves the children of `src` into `dst`, merging folders that exist on both sides and renaming clashes. */
export async function mergeInto(p: Storage, src: string[], dst: string[]): Promise<void> {
  const from = (await p.list(src)) ?? [];
  const to = (await p.list(dst)) ?? [];
  const taken = new Set(to.map((k) => lower(k.name)));
  for (const k of from) {
    if (k.name === TRASH_MARK) continue;
    const twin = to.find((t) => lower(t.name) === lower(k.name));
    if (twin && twin.isDir && k.isDir && !BUNDLE_RE.test(k.name)) {
      await mergeInto(p, [...src, k.name], [...dst, twin.name]);
      continue;
    }
    let name = k.name;
    for (let n = 1; taken.has(lower(name)); n++) {
      name = k.name.replace(/(\.note)?$/i, (ext) => ` (restored${n > 1 ? ` ${n}` : ''})${ext}`);
    }
    taken.add(lower(name));
    await p.move([...src, k.name], [...dst, name], k.isDir);
  }
  await p.remove(src, true);
}

/**
 * Puts a deleted folder back under its original parent (merging if the name exists again). `rel` is relative to
 * _Trash: one segment for a folder deleted on its own, more for a sub-folder of a deleted folder.
 */
export async function restoreTrashedFolder(p: Storage, rel: string[]): Promise<{ path: string; merged: boolean }> {
  if (rel.length === 0) throw bad('Choose a folder to restore.');
  const slot = [TRASH, ...rel];
  if (!(await p.list(slot))) throw new HttpError(404, 'Folder not found in the trash. Refresh the trash.');
  const mark = await readMark(p, [TRASH, rel[0]]);
  const target = [...(mark ? mark.from.split('/').filter(Boolean) : [unstamp(rel[0])]), ...rel.slice(1)];
  for (const seg of target) if (!isVisibleFolder(seg)) throw bad('This folder cannot be restored: its original path is invalid.');
  await mkdirp(p, target.slice(0, -1));
  if (await p.list(target)) {
    await mergeInto(p, slot, target);
    return { path: target.join('/'), merged: true };
  }
  await p.move(slot, target, true);
  await p.remove([...target, TRASH_MARK], false).catch(() => undefined);
  return { path: target.join('/'), merged: false };
}

/** Permanently deletes one note (with `id`) or one folder from the trash. */
export async function deleteTrashed(p: Storage, rel: string[], id?: string): Promise<void> {
  const segs = [TRASH, ...rel];
  if (id) {
    const kids = await requireFolder(p, segs, 'Trash item');
    const bundle = findBundle(kids, id);
    if (!bundle) throw new HttpError(404, 'Note not found in the trash. Refresh the trash.');
    await p.remove([...segs, bundle.name], true);
    return;
  }
  if (rel.length === 0) throw bad('Choose what to delete.');
  await p.remove(segs, true);
}

export async function emptyTrash(p: Storage): Promise<void> {
  await p.remove([TRASH], true);
}

/**
 * Deletes for good what has been in the trash for more than `days` days. Only items with a recorded trashing date are
 * touched (a note or folder without one is left alone). Returns how many items were removed.
 */
export async function purgeTrash(p: Storage, days: number, now = Date.now()): Promise<number> {
  if (!Number.isFinite(days) || days < 1) return 0;
  const cutoff = now - days * 86_400_000;
  const old = (iso: string | null | undefined) => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) && t < cutoff;
  };
  const top = await listTrash(p, []);
  let n = 0;
  for (const f of top.folders) {
    if (f.from && old(f.deleted)) {
      await deleteTrashed(p, [f.name]);
      n++;
    }
  }
  for (const note of top.notes) {
    if (note.trashed && old(note.trashed)) {
      await deleteTrashed(p, [], note.id);
      n++;
    }
  }
  return n;
}
