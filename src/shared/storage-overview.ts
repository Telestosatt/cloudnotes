/**
 * The numbers behind Settings > Storage: how much the notes hold, split into text and files, and where the bytes
 * are. Pure functions over the search index's records, so no storage call is ever needed.
 */

export interface StorageRecord {
  id: string;
  title: string;
  folder: string;
  textBytes?: number;
  mediaBytes?: number;
}

export interface StorageRow {
  /** Folder path ('' = the top folder) or, for notes, the note's ID. */
  key: string;
  label: string;
  /** Folder: notes directly in it. */
  notes: number;
  bytes: number;
  /** The files of some notes are not counted yet, so `bytes` is "at least". */
  atLeast: boolean;
}

export interface StorageOverview {
  notes: number;
  textBytes: number;
  mediaBytes: number;
  bytes: number;
  /** Notes whose text or files are not counted yet. */
  uncounted: number;
  folders: StorageRow[];
  biggestNotes: StorageRow[];
}

const isUncounted = (r: StorageRecord) => r.textBytes === undefined || r.mediaBytes === undefined;

/** `top` = how many folders and notes to list. A folder is measured by the notes directly in it, so rows never overlap. */
export function storageOverview(records: readonly StorageRecord[], top = 5): StorageOverview {
  let text = 0;
  let media = 0;
  let uncounted = 0;
  const byFolder = new Map<string, StorageRow>();
  const noteRows: StorageRow[] = [];
  for (const r of records) {
    const t = r.textBytes ?? 0;
    const m = r.mediaBytes ?? 0;
    text += t;
    media += m;
    const un = isUncounted(r);
    if (un) uncounted++;
    const f = byFolder.get(r.folder) ?? { key: r.folder, label: r.folder, notes: 0, bytes: 0, atLeast: false };
    f.notes++;
    f.bytes += t + m;
    if (un) f.atLeast = true;
    byFolder.set(r.folder, f);
    noteRows.push({ key: r.id, label: r.title || 'Untitled', notes: 1, bytes: t + m, atLeast: un });
  }
  const bySize = (a: StorageRow, b: StorageRow) => b.bytes - a.bytes || a.label.localeCompare(b.label);
  return {
    notes: records.length,
    textBytes: text,
    mediaBytes: media,
    bytes: text + media,
    uncounted,
    folders: [...byFolder.values()].sort(bySize).slice(0, top),
    biggestNotes: noteRows.sort(bySize).slice(0, top),
  };
}
