import { makeSnippet } from '../../shared/snippet';
import { HttpError } from '../env';
import type { Storage, StorageEntry } from '../storage/types';
import { PARTS_MANIFEST, PARTS_DIR } from '../../shared/media';
import { BUNDLE_RE, CONFIG_FILE, ENRICH_LIMIT, NoteFull, NotePatch, NoteSummary, TitleAlign, conflict, lower, mapLimit, noteFile, renameEntry, requireFolder, te } from './common';
import { trashSlot } from './folders';
import { Meta, alignOf, parseNote, serializeNote, toNoteFields } from './frontmatter';
import { loadConfig } from './ids';
import { queueLinkUpdate } from './links';
import { bundleName, cleanTitle, fileTitle, findBundle, noteTitleKeys } from './names';

/** Notes: list, create, read, update, move and trash. */

/**
 * `light` lists the notes without opening any of them (one request for the whole folder): the title and ID come from the
 * folder names and `updated` is the folder's modified time. The browser's search index fills in the rest from its own copy.
 */
export async function listNotes(p: Storage, folder: string[], light = false): Promise<{ notes: NoteSummary[]; truncated: boolean }> {
  return summariseNotes(p, folder, await requireFolder(p, folder), light);
}

export async function summariseNotes(
  p: Storage,
  folder: string[],
  kids: StorageEntry[],
  light = false,
): Promise<{ notes: NoteSummary[]; truncated: boolean }> {
  const bundles = kids
    .map((k) => ({ k, m: k.isDir ? BUNDLE_RE.exec(k.name) : null }))
    .filter((x): x is { k: StorageEntry; m: RegExpExecArray } => x.m !== null)
    .sort((a, b) => (b.k.modified ?? '').localeCompare(a.k.modified ?? ''));

  const notes = await mapLimit(bundles, 8, async ({ k, m }, idx): Promise<NoteSummary> => {
    const fallback = k.modified ?? new Date(0).toISOString();
    const base: NoteSummary = {
      ...toNoteFields({}, m[1], m[2], folder, fallback),
      snippet: '',
    };
    if (light || idx >= ENRICH_LIMIT) return base;
    try {
      const text = await p.readText([...folder, k.name, noteFile(m[1])], 2048);
      if (!text) return base;
      const { meta, body } = parseNote(text);
      const trashed = typeof meta.trashed === 'string' ? meta.trashed : undefined;
      return { ...toNoteFields(meta, m[1], m[2], folder, fallback), snippet: makeSnippet(body), ...(trashed ? { trashed } : {}) };
    } catch {
      return base;
    }
  });
  notes.sort((a, b) => b.updated.localeCompare(a.updated));
  return { notes, truncated: !light && bundles.length > ENRICH_LIMIT };
}

/**
 * Creates a note bundle with its first content in one step. Every validation (folder exists, title not a
 * duplicate) runs BEFORE an ID is allocated, so a rejected request never consumes an ID.
 */
export async function createNote(
  p: Storage,
  folder: string[],
  rawTitle?: string,
  body = '',
  starred = false,
  titleAlign?: TitleAlign,
): Promise<NoteFull> {
  // The folder listing (for the title check) and the ID counter do not depend on each other: read them together.
  const [kids, cfg] = await Promise.all([requireFolder(p, folder), loadConfig(p)]);
  const taken = noteTitleKeys(kids);
  let title: string;
  if (rawTitle !== undefined && rawTitle.trim() !== '') {
    title = cleanTitle(rawTitle) || 'Untitled';
    if (taken.has(lower(fileTitle(title)))) {
      throw conflict(`A note named "${title}" already exists in this folder (names are not case-sensitive).`);
    }
  } else {
    title = 'Untitled';
    for (let n = 2; taken.has(lower(title)); n++) title = `Untitled ${n}`;
  }

  const id = `${cfg.idPrefix}${cfg.nextNumber}`;
  // The counter moves on BEFORE anything is made with this ID: if that write fails nothing exists yet, and if it
  // succeeds and making the note fails, the ID is merely skipped. (Doing both at once could leave a note behind with
  // an ID the counter would hand out again.)
  await p.writeText([CONFIG_FILE], JSON.stringify({ ...cfg, nextNumber: cfg.nextNumber + 1 }, null, 2));
  const now = new Date().toISOString();
  const bundle = [...folder, bundleName(id, title)];
  // The `media` folder is not made here: the first upload creates it (ensureMediaFolder), and reading or deleting
  // media copes with it missing (as for notes made before media existed).
  await p.makeDir(bundle);
  let noteText = '';
  try {
    const meta: Meta = { id, title, created: now, updated: now, starred, folder: folder.join('/') };
    if (titleAlign === 'center' || titleAlign === 'right') meta.titleAlign = titleAlign;
    meta.mediaBytes = 0; // a new note has no files yet (the browser asks for a new count after it uploads some)
    noteText = serializeNote(meta, body);
    await p.writeText([...bundle, noteFile(id)], noteText);
  } catch (e) {
    await p.remove(bundle, true).catch(() => undefined);
    throw e;
  }
  await queueLinkUpdate(p, id, body);
  return { id, title, folder: folder.join('/'), created: now, updated: now, starred, bundle: bundle[bundle.length - 1], body, ...(titleAlign === 'center' || titleAlign === 'right' ? { titleAlign } : {}), size: te.encode(noteText).length, mediaBytes: 0 };
}

/** True for a folder name the browser may use as a shortcut: this note's own `.note` folder, nothing path-like. */
export const usableHint = (id: string, hint?: string | null): hint is string =>
  !!hint && hint.startsWith(`${id}_`) && BUNDLE_RE.test(hint) && !/[\\/]/.test(hint);

export interface LocatedNote {
  name: string;
  /** The folder's modified time; only known when the folder was listed. */
  modified?: string;
  text: string | null;
  /** The folder's listing, when it had to be read (a rename needs it for the name-clash check). */
  kids?: StorageEntry[];
}

/**
 * Finds a note's `.note` folder and reads its note.md. The browser usually knows the folder's name already, so
 * the file is tried directly first (one storage call instead of listing the whole folder, which also gets slower
 * as the folder fills up). If the note was renamed or moved meanwhile, or its note.md lacks dates, the file is
 * simply not usable that way and the normal listing path below finds it.
 */
export async function locateNote(p: Storage, folder: string[], id: string, hint?: string | null): Promise<LocatedNote> {
  if (usableHint(id, hint)) {
    // Any trouble on this shortcut (a server answering 409 instead of 404, a one-off 500, a dropped connection) just
    // means taking the normal path below, which reports a real problem the usual way.
    const text = await p.readText([...folder, hint, noteFile(id)]).catch(() => null);
    if (text !== null) {
      const { meta } = parseNote(text);
      if (typeof meta.created === 'string' && typeof meta.updated === 'string') return { name: hint, text };
    }
  }
  const kids = await requireFolder(p, folder);
  const bundle = findBundle(kids, id);
  if (!bundle) throw new HttpError(404, 'Note not found. It may have been moved or deleted. Refresh the note list.');
  return { name: bundle.name, modified: bundle.modified ?? undefined, text: await p.readText([...folder, bundle.name, noteFile(id)]), kids };
}

/**
 * How many bytes the media files of a note take (the media folder, including the pieces of split files), or null when
 * the storage does not say. `leave` are files that are about to be deleted. One listing of media/, plus one more
 * for each split file.
 */
export async function mediaFolderBytes(p: Storage, bundle: string[], leave: ReadonlySet<string> = new Set()): Promise<number | null> {
  const kids = await p.list([...bundle, 'media']);
  if (!kids) return 0;
  let total = 0;
  for (const k of kids) {
    if (k.isDir || leave.has(k.name)) continue;
    if (k.size === undefined) return null;
    total += k.size;
  }
  if (kids.some((k) => k.isDir && k.name === PARTS_DIR)) {
    const split = (await p.list([...bundle, 'media', PARTS_DIR])) ?? [];
    const dirs = split.filter((k) => k.isDir && !leave.has(k.name));
    const sums = await mapLimit(dirs, 4, async (d): Promise<number | null> => {
      const parts = (await p.list([...bundle, 'media', PARTS_DIR, d.name])) ?? [];
      let n = 0;
      for (const f of parts) {
        if (f.isDir || f.name === PARTS_MANIFEST) continue;
        if (f.size === undefined) return null;
        n += f.size;
      }
      return n;
    });
    for (const n of sums) {
      if (n === null) return null;
      total += n;
    }
  }
  return total;
}

/** The size fields of a note: its text file plus the last counted media size (nothing when the media was never counted). */
export function sizeFields(textBytes: number, meta: Meta): { size?: number; mediaBytes?: number } {
  const m = meta.mediaBytes;
  return typeof m === 'number' && m >= 0 ? { size: textBytes + m, mediaBytes: m } : {};
}

/**
 * Counts the media of one note and remembers the number in its note.md (the note's `updated` time is left alone, so
 * nothing counts as an edit). This is what the "Show size" button asks for, and what a note made before sizes existed uses once.
 */
export async function measureNote(p: Storage, folder: string[], id: string, hint?: string | null): Promise<NoteFull> {
  const loc = await locateNote(p, folder, id, hint);
  const m = BUNDLE_RE.exec(loc.name)!;
  const { meta, body } = loc.text ? parseNote(loc.text) : { meta: {} as Meta, body: '' };
  const bytes = await mediaFolderBytes(p, [...folder, loc.name]);
  if (bytes === null) throw new HttpError(502, 'Your cloud storage does not report file sizes, so the size cannot be worked out.');
  meta.mediaBytes = bytes;
  const text = serializeNote(meta, body);
  if (loc.text !== null) await p.writeText([...folder, loc.name, noteFile(id)], text);
  return { ...toNoteFields(meta, id, m[2], folder, loc.modified ?? new Date(0).toISOString()), bundle: loc.name, body, ...sizeFields(te.encode(text).length, meta) };
}

export async function getNote(p: Storage, folder: string[], id: string, hint?: string | null): Promise<NoteFull> {
  const loc = await locateNote(p, folder, id, hint);
  const m = BUNDLE_RE.exec(loc.name)!;
  const { meta, body } = loc.text ? parseNote(loc.text) : { meta: {} as Meta, body: '' };
  return { ...toNoteFields(meta, id, m[2], folder, loc.modified ?? new Date(0).toISOString()), bundle: loc.name, body, ...sizeFields(te.encode(loc.text ?? '').length, meta) };
}

/** Saves body/title/starred. A changed title renames the .note folder but always keeps the note ID. */
export async function updateNote(
  p: Storage,
  folder: string[],
  id: string,
  patch: NotePatch,
  baseUpdated?: string,
  hint?: string | null,
): Promise<NoteFull> {
  const loc = await locateNote(p, folder, id, hint);
  let bundle = { name: loc.name, modified: loc.modified };
  const m = BUNDLE_RE.exec(bundle.name)!;

  const text = loc.text;
  const parsed = text ? parseNote(text) : { meta: {} as Meta, body: '' };
  const meta = parsed.meta;

  if (baseUpdated && typeof meta.updated === 'string' && meta.updated !== baseUpdated) {
    throw conflict('This note was changed somewhere else after you opened it. Reload it before saving.', { code: 'stale' });
  }

  const currentTitle = typeof meta.title === 'string' && meta.title ? meta.title : m[2];
  const title = patch.title !== undefined ? cleanTitle(patch.title) || 'Untitled' : currentTitle;
  const newName = bundleName(id, title);

  let kids = loc.kids;
  if (newName !== bundle.name && !kids) {
    // Found through the browser's hint, whose spelling may differ from the real folder name (Koofr ignores letter
    // case): look at the real name before deciding whether this save renames anything.
    kids = await requireFolder(p, folder);
    const real = findBundle(kids, id);
    if (!real) throw new HttpError(404, 'Note not found. It may have been moved or deleted. Refresh the note list.');
    bundle = { name: real.name, modified: real.modified ?? undefined };
  }
  let bundleSegs = [...folder, bundle.name];
  if (newName !== bundle.name) {
    const clash = noteTitleKeys(kids ?? []).get(lower(fileTitle(title)));
    if (clash && clash !== id) {
      throw conflict(`A note named "${title}" already exists in this folder (names are not case-sensitive).`);
    }
    await renameEntry(p, folder, bundle.name, newName, true);
    bundleSegs = [...folder, newName];
  }

  const now = new Date().toISOString();
  meta.id = id;
  meta.title = title;
  meta.folder = folder.join('/');
  if (typeof meta.created !== 'string') meta.created = bundle.modified ?? now;
  meta.updated = now;
  meta.starred = patch.starred !== undefined ? patch.starred : meta.starred === true;
  if (patch.titleAlign === 'left') delete meta.titleAlign;
  else if (patch.titleAlign === 'center' || patch.titleAlign === 'right') meta.titleAlign = patch.titleAlign;
  const body = patch.body !== undefined ? patch.body : parsed.body;

  // The media size is counted again only when files were added or are being removed (or never counted before):
  // a text edit just reuses the last number, so it costs no extra storage call.
  if (patch.mediaChanged === true || (patch.body !== undefined && typeof meta.mediaBytes !== 'number')) {
    try {
      const n = await mediaFolderBytes(p, bundleSegs, new Set(patch.removedMedia ?? []));
      if (n === null) delete meta.mediaBytes;
      else meta.mediaBytes = n;
    } catch {
      delete meta.mediaBytes; // not counted this time: the size shows "Show size" until it is
    }
  }
  const newText = serializeNote(meta, body);
  try {
    await p.writeText([...bundleSegs, noteFile(id)], newText);
  } catch (e) {
    if (newName !== bundle.name) await renameEntry(p, folder, newName, bundle.name, true).catch(() => undefined);
    throw e;
  }
  if (patch.body !== undefined) {
    // Awaited on purpose: answering first would let the browser's next save (possibly handled by another server
    // instance) read the shared link file before this update lands, and one of the two would be lost.
    await queueLinkUpdate(p, id, body);
  }
  return {
    id,
    title,
    folder: folder.join('/'),
    created: meta.created as string,
    updated: now,
    starred: meta.starred === true,
    bundle: newName,
    body,
    ...alignOf(meta),
    ...sizeFields(te.encode(newText).length, meta),
  };
}

export async function moveNote(p: Storage, folder: string[], id: string, dest: string[]): Promise<NoteFull> {
  if (folder.join('/') === dest.join('/')) return getNote(p, folder, id);
  const kids = await requireFolder(p, folder);
  const bundle = findBundle(kids, id);
  if (!bundle) throw new HttpError(404, 'Note not found. It may have been moved or deleted. Refresh the note list.');
  const m = BUNDLE_RE.exec(bundle.name)!;
  const destKids = await requireFolder(p, dest, 'Destination folder');
  if (noteTitleKeys(destKids).has(lower(m[2]))) {
    throw conflict(`The destination already contains a note named "${m[2]}" (names are not case-sensitive).`);
  }
  await p.move([...folder, bundle.name], [...dest, bundle.name], true);

  // Keep the advisory `folder` field in note.md in sync (the real location is always the .note folder's parent).
  try {
    const text = await p.readText([...dest, bundle.name, noteFile(id)]);
    if (text) {
      const { meta, body } = parseNote(text);
      meta.folder = dest.join('/');
      await p.writeText([...dest, bundle.name, noteFile(id)], serializeNote(meta, body));
    }
  } catch {
    /* best effort */
  }
  return getNote(p, dest, id);
}

/** Soft delete: moves the whole .note bundle (note.md + media/) into _Trash. */
export async function trashNote(p: Storage, folder: string[], id: string): Promise<void> {
  const kids = await requireFolder(p, folder);
  const bundle = findBundle(kids, id);
  if (!bundle) throw new HttpError(404, 'Note not found. It may have been moved or deleted. Refresh the note list.');
  const text = await p.readText([...folder, bundle.name, noteFile(id)]);
  const parsed = text ? parseNote(text) : null;
  const slot = await trashSlot(p, bundle.name);
  await p.move([...folder, bundle.name], slot, true);
  if (parsed) {
    try {
      parsed.meta.trashed = new Date().toISOString();
      parsed.meta.trashedFrom = folder.join('/');
      await p.writeText([...slot, noteFile(id)], serializeNote(parsed.meta, parsed.body));
    } catch {
      /* best effort: the bundle is already in _Trash */
    }
  }
}
