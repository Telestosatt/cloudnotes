import type { Storage } from '../storage/types';
import { extractLinkIds } from '../../shared/links';
import { BUNDLE_RE, ID_RE, mapLimit, noteFile, te } from './common';
import { Meta, parseNote, toNoteFields } from './frontmatter';
import { findBundle, isVisibleFolder } from './names';

/** The note index and the backlinks file (.cloudnotes-links.json). */

export const LINKS_FILE = '.cloudnotes-links.json';
export type LinkMap = Record<string, string[]>;

export interface IndexNote {
  id: string;
  title: string;
  folder: string;
  /** The .note folder's modified time as the storage reports it; the browser's search index uses it to spot changed notes. */
  modified?: string;
}

/**
 * Lists the notes (id, title from the .note folder name, folder) in the given folders and returns the
 * sub-folders still to scan. The browser calls this repeatedly, a few folders at a time, which keeps every
 * request well under the Workers subrequest limit while still covering an unlimited tree.
 */
export async function indexFolders(p: Storage, folders: string[][]): Promise<{ notes: IndexNote[]; next: string[] }> {
  const notes: IndexNote[] = [];
  const next: string[] = [];
  const listed = await mapLimit(folders, 6, async (segs) => ({ segs, kids: await p.list(segs) }));
  for (const { segs, kids } of listed) {
    if (!kids) continue;
    for (const k of kids) {
      if (!k.isDir) continue;
      const m = BUNDLE_RE.exec(k.name);
      if (m) notes.push({ id: m[1], title: m[2], folder: segs.join('/'), ...(k.modified ? { modified: k.modified } : {}) });
      else if (isVisibleFolder(k.name)) next.push([...segs, k.name].join('/'));
    }
  }
  return { notes, next };
}

/** note id -> ids it links to. Stored next to the notes so the data stays portable. */
export async function readLinks(p: Storage): Promise<LinkMap> {
  const raw = await p.readText([LINKS_FILE]);
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as { links?: Record<string, unknown> };
    const out: LinkMap = {};
    for (const [k, arr] of Object.entries(v.links ?? {})) {
      if (ID_RE.test(k) && Array.isArray(arr)) out[k] = arr.filter((x): x is string => typeof x === 'string' && ID_RE.test(x));
    }
    return out;
  } catch {
    return {};
  }
}

export const writeLinks = (p: Storage, links: LinkMap) => p.writeText([LINKS_FILE], JSON.stringify({ version: 1, links }));

/**
 * Link-index updates run one after another (per server instance): they read and rewrite one shared file, and two
 * saves in quick succession would otherwise overwrite each other's entry. Failures are logged, never thrown: the
 * index is rebuilt by a rescan, and must not make a saved note look unsaved.
 */
export let linkChain: Promise<unknown> = Promise.resolve();
export function queueLinkUpdate(p: Storage, id: string, body: string): Promise<void> {
  const next = linkChain.then(() => recordLinks(p, id, body)).catch((e) => console.error('link index update failed', e));
  linkChain = next;
  return next;
}

/** Updates one note's outgoing links after it is saved (skips the write when nothing changed). */
export async function recordLinks(p: Storage, id: string, body: string): Promise<void> {
  const ids = extractLinkIds(body, id);
  const links = await readLinks(p);
  const prev = links[id];
  if (prev && prev.length === ids.length && prev.every((x) => ids.includes(x))) return;
  links[id] = ids;
  await writeLinks(p, links);
}

/** (Re)reads the given notes and records their outgoing links. Used to index notes that existed before backlinks. */
/** What the browser's search index needs from one note. */
export interface IndexedNote {
  id: string;
  title: string;
  folder: string;
  created: string;
  updated: string;
  starred: boolean;
  body: string;
  /** Set when the text was cut for the index (very long notes). */
  cut?: boolean;
  /** The note file's size in bytes, and the media size kept in it (missing = not counted yet). */
  textBytes: number;
  mediaBytes?: number;
}
export const INDEX_BODY_MAX = 1_000_000;

/** Reads up to 12 notes for the search index (a few at a time, so one request stays far below the subrequest limit). */
export async function readNotesForIndex(p: Storage, items: { folder: string[]; id: string }[]): Promise<IndexedNote[]> {
  const byFolder = new Map<string, { segs: string[]; ids: string[] }>();
  for (const it of items) {
    const key = it.folder.join('/');
    const g = byFolder.get(key) ?? { segs: it.folder, ids: [] };
    g.ids.push(it.id);
    byFolder.set(key, g);
  }
  const listed = await mapLimit([...byFolder.values()], 6, async (g) => ({ g, kids: await p.list(g.segs) }));
  const jobs: { id: string; folder: string[]; title: string; modified: string; path: string[] }[] = [];
  for (const { g, kids } of listed) {
    for (const id of g.ids) {
      const b = kids ? findBundle(kids, id) : undefined;
      const m = b ? BUNDLE_RE.exec(b.name) : null;
      if (b && m) jobs.push({ id, folder: g.segs, title: m[2], modified: b.modified ?? new Date(0).toISOString(), path: [...g.segs, b.name, noteFile(id)] });
    }
  }
  const out = await mapLimit(jobs, 6, async (j): Promise<IndexedNote | null> => {
    try {
      const t = await p.readText(j.path);
      const { meta, body } = t ? parseNote(t) : { meta: {} as Meta, body: '' };
      const f = toNoteFields(meta, j.id, j.title, j.folder, j.modified);
      const cut = body.length > INDEX_BODY_MAX;
      return { id: f.id, title: f.title, folder: f.folder, created: f.created, updated: f.updated, starred: f.starred, body: cut ? body.slice(0, INDEX_BODY_MAX) : body, ...(cut ? { cut } : {}), textBytes: te.encode(t ?? '').length, ...(typeof meta.mediaBytes === 'number' ? { mediaBytes: meta.mediaBytes } : {}) };
    } catch {
      return null;
    }
  });
  return out.filter((n): n is IndexedNote => n !== null);
}

export async function indexNoteLinks(p: Storage, items: { folder: string[]; id: string }[]): Promise<LinkMap> {
  const byFolder = new Map<string, { segs: string[]; ids: string[] }>();
  for (const it of items) {
    const key = it.folder.join('/');
    const g = byFolder.get(key) ?? { segs: it.folder, ids: [] };
    g.ids.push(it.id);
    byFolder.set(key, g);
  }
  const listed = await mapLimit([...byFolder.values()], 6, async (g) => ({ g, kids: await p.list(g.segs) }));
  const jobs: { id: string; path: string[] }[] = [];
  for (const { g, kids } of listed) {
    for (const id of g.ids) {
      const b = kids ? findBundle(kids, id) : undefined;
      if (b) jobs.push({ id, path: [...g.segs, b.name, noteFile(id)] });
    }
  }
  const bodies = await mapLimit(jobs, 6, async (j) => {
    try {
      const t = await p.readText(j.path);
      return t ? parseNote(t).body : '';
    } catch {
      return null;
    }
  });
  const found: LinkMap = {};
  jobs.forEach((j, i) => {
    const b = bodies[i];
    if (b !== null) found[j.id] = extractLinkIds(b, j.id);
  });
  if (Object.keys(found).length > 0) {
    const links = await readLinks(p);
    Object.assign(links, found);
    await writeLinks(p, links);
  }
  return found;
}
