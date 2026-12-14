import { cleanSegments } from '../storage/path';
import type { StorageEntry } from '../storage/types';
import { BUNDLE_RE, TRASH, bad, lower } from './common';

/** Folder and note names: what is allowed, how a title becomes a file name, how a .note folder is recognised. */

export const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f\u007f]/;
export const isVisibleFolder = (n: string) => !n.startsWith('.') && !/\.note$/i.test(n) && lower(n) !== lower(TRASH);

/** Validates a client-supplied folder path (relative to the Notes Base Folder). '' is the root. */
export function folderSegs(raw: unknown): string[] {
  const segs = cleanSegments(typeof raw === 'string' ? raw : '', 'Folder');
  for (const s of segs) if (!isVisibleFolder(s)) throw bad('Invalid folder path.');
  return segs;
}

export function validateFolderName(raw: string): string {
  const name = raw.normalize('NFC').trim();
  if (!name) throw bad('Folder name cannot be empty.');
  if (name.length > 100) throw bad('Folder name is too long (max 100 characters).');
  if (FORBIDDEN.test(name)) throw bad('Folder names cannot contain \\ / : * ? " < > |');
  if (name.startsWith('.')) throw bad('Folder names cannot start with a dot.');
  if (name.endsWith('.')) throw bad('Folder names cannot end with a dot.');
  if (/\.note$/i.test(name)) throw bad('Folder names cannot end with ".note" (reserved for notes).');
  if (lower(name) === lower(TRASH)) throw bad(`"${TRASH}" is reserved for deleted items.`);
  return name;
}

/** Display title stored in note.md. */
export function cleanTitle(raw: string): string {
  const t = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length > 200) throw bad('Title is too long (max 200 characters).');
  return t;
}

/** Title as used in the .note folder name (filesystem-safe). */
export function fileTitle(title: string): string {
  let s = title.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (s.length > 80) s = s.slice(0, 80).trim().replace(/[. ]+$/, '');
  return s || 'Untitled';
}
export const bundleName = (id: string, title: string) => `${id}_${fileTitle(title)}.note`;

export function findBundle(kids: StorageEntry[], id: string): StorageEntry | undefined {
  return kids.find((k) => k.isDir && k.name.startsWith(`${id}_`) && BUNDLE_RE.test(k.name));
}
/** Lower-cased sanitized note titles in a folder, mapped to their note id. */
export function noteTitleKeys(kids: StorageEntry[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const k of kids) {
    const m = k.isDir ? BUNDLE_RE.exec(k.name) : null;
    if (m) map.set(lower(m[2]), m[1]);
  }
  return map;
}
