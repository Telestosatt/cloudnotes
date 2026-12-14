/**
 * What the app remembers about a note on THIS browser only (never in the note file, never in the cloud storage):
 * which headings were folded and which collapsible sections were closed. Kept in one localStorage entry, trimmed by age and size, and wiped on sign-out.
 */
import type { FoldSig } from './heading-fold';

const KEY = 'cn-note-memory';
const MAX_NOTES = 300;

export interface NoteMemory {
  /** When it was last updated (ms). */
  at: number;
  folds?: FoldSig[];
  /** Which collapsible sections were closed (the n-th section and its title). */
  sections?: FoldSig[];
  /** Which code blocks were closed (the n-th code block and its name or type). */
  codes?: FoldSig[];
  /** Where you were reading: a document position and the heading above it (to find the place again if the note changed). */
  pos?: number;
  head?: FoldSig;
  /** When that position was last recorded (ms): how long you have been away is measured from here. */
  left?: number;
}
type Store = Record<string, NoteMemory>;

function load(): Store {
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Store) : {};
  } catch {
    return {};
  }
}
function save(s: Store) {
  try {
    const ids = Object.keys(s);
    if (ids.length > MAX_NOTES) {
      ids.sort((a, b) => (s[a]?.at ?? 0) - (s[b]?.at ?? 0));
      for (const id of ids.slice(0, ids.length - MAX_NOTES)) delete s[id];
    }
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable or full: remembering is only a convenience */
  }
}

export function readMemory(id: string): NoteMemory | undefined {
  return load()[id];
}

export function writeMemory(id: string, patch: Partial<Omit<NoteMemory, 'at'>>, now = Date.now()) {
  const s = load();
  const next: NoteMemory = { ...s[id], ...patch, at: now };
  for (const k of Object.keys(next) as (keyof NoteMemory)[]) if (next[k] === undefined) delete next[k];
  if (next.folds && next.folds.length === 0) delete next.folds;
  if (next.sections && next.sections.length === 0) delete next.sections;
  if (next.codes && next.codes.length === 0) delete next.codes;
  if (next.pos === undefined) {
    delete next.head;
    delete next.left;
  }
  if (Object.keys(next).length === 1) delete s[id];
  else s[id] = next;
  save(s);
}

/** Forgets what is older than `days`. */
export function pruneMemory(days: number, now = Date.now()) {
  const s = load();
  const limit = now - days * 86_400_000;
  let changed = false;
  for (const id of Object.keys(s)) {
    if ((s[id]?.at ?? 0) < limit) {
      delete s[id];
      changed = true;
    }
  }
  if (changed) save(s);
}

export function wipeMemory() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
