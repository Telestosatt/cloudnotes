/**
 * How much a folder holds: notes and bytes, the folder itself and everything below it. Pure functions over the
 * search index's records (a note's text size and, once counted, its media size), so no storage call is ever needed.
 */

export interface SizeRecord {
  id: string;
  /** The note's folder ('' = the top folder). */
  folder: string;
  /** The note file's own size in bytes. Missing in records saved before sizes were indexed. */
  textBytes?: number;
  /** Size of the note's media files. Missing = not counted yet. */
  mediaBytes?: number;
}

export interface SubFolderStats {
  name: string;
  path: string;
  /** Notes in it and below it. */
  notes: number;
  bytes: number;
  uncounted: number;
}

export interface FolderStats {
  path: string;
  name: string;
  /** Notes directly in this folder. */
  notesHere: number;
  /** Notes in this folder and below. */
  notesTotal: number;
  textBytes: number;
  mediaBytes: number;
  /** text + media. */
  bytes: number;
  /** Notes whose media size is not known yet (their text is counted, their files are not). */
  uncounted: number;
  subs: SubFolderStats[];
}

const inside = (folder: string, path: string) => path === '' || folder === path || folder.startsWith(path + '/');

function sum(recs: SizeRecord[]) {
  let text = 0;
  let media = 0;
  let uncounted = 0;
  for (const r of recs) {
    text += r.textBytes ?? 0;
    media += r.mediaBytes ?? 0;
    if (r.textBytes === undefined || r.mediaBytes === undefined) uncounted++;
  }
  return { text, media, uncounted };
}

/**
 * The numbers for one folder. `knownChildren` are the names of its sub-folders from the folder tree, so that
 * sub-folders without notes are listed as well (they only show up in the records when they hold a note).
 */
export function folderStats(records: readonly SizeRecord[], path: string, name: string, knownChildren: readonly string[] = []): FolderStats {
  const below = records.filter((r) => inside(r.folder, path));
  const prefix = path ? path + '/' : '';
  const names = new Set(knownChildren);
  for (const r of below) {
    if (r.folder === path) continue;
    names.add(r.folder.slice(prefix.length).split('/')[0]);
  }
  const subs: SubFolderStats[] = [...names].map((n) => {
    const p = prefix + n;
    const recs = below.filter((r) => inside(r.folder, p));
    const s = sum(recs);
    return { name: n, path: p, notes: recs.length, bytes: s.text + s.media, uncounted: s.uncounted };
  });
  subs.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  const all = sum(below);
  return {
    path,
    name,
    notesHere: below.filter((r) => r.folder === path).length,
    notesTotal: below.length,
    textBytes: all.text,
    mediaBytes: all.media,
    bytes: all.text + all.media,
    uncounted: all.uncounted,
    subs,
  };
}
