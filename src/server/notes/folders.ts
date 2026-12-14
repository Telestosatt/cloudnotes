import { HttpError } from '../env';
import type { Storage } from '../storage/types';
import { FolderNode, TRASH, TRASH_MARK, TrashMark, bad, conflict, lower, renameEntry, requireFolder, stamp } from './common';
import { isVisibleFolder, validateFolderName } from './names';

/** Folders: list, create, rename, move and delete (delete moves to the trash). */

export async function listFolders(p: Storage, parent: string[]): Promise<FolderNode[]> {
  const kids = await requireFolder(p, parent);
  return kids
    .filter((k) => k.isDir && isVisibleFolder(k.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
    .map((k) => ({ name: k.name, path: [...parent, k.name].join('/') }));
}

export async function createFolder(p: Storage, parent: string[], rawName: string): Promise<FolderNode> {
  const name = validateFolderName(rawName);
  const kids = await requireFolder(p, parent, 'Parent folder');
  if (kids.some((k) => lower(k.name) === lower(name))) {
    throw conflict(`A folder named "${name}" already exists here (folder names are not case-sensitive).`);
  }
  await p.makeDir([...parent, name]);
  return { name, path: [...parent, name].join('/') };
}

export async function renameFolder(p: Storage, path: string[], rawName: string): Promise<FolderNode> {
  if (path.length === 0) throw bad('The root folder cannot be renamed.');
  const parent = path.slice(0, -1);
  const current = path[path.length - 1];
  const name = validateFolderName(rawName);
  const kids = await requireFolder(p, parent);
  if (!kids.some((k) => k.isDir && k.name === current)) throw new HttpError(404, 'Folder not found. Refresh the folder tree.');
  if (kids.some((k) => k.name !== current && lower(k.name) === lower(name))) {
    throw conflict(`A folder named "${name}" already exists here (folder names are not case-sensitive).`);
  }
  await renameEntry(p, parent, current, name, true);
  return { name, path: [...parent, name].join('/') };
}

export async function moveFolder(p: Storage, path: string[], dest: string[]): Promise<FolderNode> {
  if (path.length === 0) throw bad('The root folder cannot be moved.');
  const name = path[path.length - 1];
  const pl = path.map(lower);
  const dl = dest.map(lower);
  if (dl.length >= pl.length && pl.every((s, i) => dl[i] === s)) {
    throw bad('A folder cannot be moved into itself or one of its subfolders.');
  }
  if (dest.join('/') === path.slice(0, -1).join('/')) throw bad('That folder is already in the chosen location.');
  const destKids = await requireFolder(p, dest, 'Destination folder');
  if (destKids.some((k) => lower(k.name) === lower(name))) {
    throw conflict(`The destination already contains a folder named "${name}" (names are not case-sensitive).`);
  }
  await requireFolder(p, path.slice(0, -1)); // source parent must still exist
  await p.move(path, [...dest, name], true);
  return { name, path: [...dest, name].join('/') };
}

export async function trashSlot(p: Storage, name: string): Promise<string[]> {
  let kids = await p.list([TRASH]);
  if (!kids) {
    await p.makeDir([TRASH]);
    kids = [];
  }
  const taken = new Set(kids.map((k) => lower(k.name)));
  const finalName = taken.has(lower(name)) ? name.replace(/(\.note)?$/i, (m) => ` (${stamp()})${m}`) : name;
  return [TRASH, finalName];
}

/** Empty folders are deleted outright; folders with content are moved to _Trash so nothing is lost. */
export async function deleteFolder(p: Storage, path: string[]): Promise<{ trashed: boolean }> {
  if (path.length === 0) throw bad('The root folder cannot be deleted.');
  const kids = await p.list(path);
  if (!kids) throw new HttpError(404, 'Folder not found. Refresh the folder tree.');
  if (kids.length === 0) {
    await p.remove(path, true);
    return { trashed: false };
  }
  const slot = await trashSlot(p, path[path.length - 1]);
  await p.move(path, slot, true);
  try {
    // Remember where the folder came from, so Restore can put it back under the same parent.
    const mark: TrashMark = { from: path.join('/'), at: new Date().toISOString() };
    await p.writeText([...slot, TRASH_MARK], JSON.stringify(mark));
  } catch {
    /* best effort: the folder is already in _Trash */
  }
  return { trashed: true };
}
