import type { Storage } from '../storage/types';
import { BOOKMARKS_CONFIG_FILE, BUNDLE_RE, BookmarksConfig, CONFIG_FILE, NotesConfig, PREFIX_RE, bad } from './common';

/** Note and bookmark IDs: the prefix and counters kept in .cloudnotes.json. */

export async function scanMaxNumber(p: Storage): Promise<number> {
  let max = 0;
  const queue: string[][] = [[]];
  let calls = 0;
  while (queue.length && calls < 60) {
    const segs = queue.shift()!;
    calls++;
    const kids = await p.list(segs);
    if (!kids) continue;
    for (const k of kids) {
      if (!k.isDir) continue;
      const m = BUNDLE_RE.exec(k.name);
      if (m) max = Math.max(max, Number(m[1].split('-').pop()));
      else if (!k.name.startsWith('.')) queue.push([...segs, k.name]);
    }
  }
  return max;
}

export async function loadConfig(p: Storage): Promise<NotesConfig> {
  const raw = await p.readText([CONFIG_FILE]);
  if (raw) {
    try {
      const c = JSON.parse(raw) as Partial<NotesConfig>;
      if (typeof c.idPrefix === 'string' && PREFIX_RE.test(c.idPrefix) && Number.isInteger(c.nextNumber)) {
        return { version: 1, idPrefix: c.idPrefix, nextNumber: c.nextNumber as number };
      }
    } catch {
      /* fall through and rebuild */
    }
  }
  const cfg: NotesConfig = { version: 1, idPrefix: 'NT-', nextNumber: Math.max(1000, await scanMaxNumber(p)) + 1 };
  await p.writeText([CONFIG_FILE], JSON.stringify(cfg, null, 2));
  return cfg;
}

export async function setIdPrefix(p: Storage, prefix: string): Promise<NotesConfig> {
  const idPrefix = prefix.trim();
  if (!PREFIX_RE.test(idPrefix)) throw bad('ID prefix must be 1-10 letters or digits, start with a letter, and end with "-" (for example NT-).');
  const cfg = await loadConfig(p);
  const next = { ...cfg, idPrefix };
  await p.writeText([CONFIG_FILE], JSON.stringify(next, null, 2));
  return next;
}

export async function loadBookmarksConfig(p: Storage): Promise<BookmarksConfig> {
  const raw = await p.readText([BOOKMARKS_CONFIG_FILE]);
  if (raw) {
    try {
      const c = JSON.parse(raw) as Partial<BookmarksConfig>;
      if (typeof c.idPrefix === 'string' && PREFIX_RE.test(c.idPrefix) && Number.isInteger(c.nextNumber)) {
        return { version: 1, idPrefix: c.idPrefix, nextNumber: c.nextNumber as number };
      }
    } catch {
      /* fall through and rebuild */
    }
  }
  const cfg: BookmarksConfig = { version: 1, idPrefix: 'BM-', nextNumber: 1000 };
  await p.writeText([BOOKMARKS_CONFIG_FILE], JSON.stringify(cfg, null, 2));
  return cfg;
}

export async function setBookmarkIdPrefix(p: Storage, prefix: string): Promise<BookmarksConfig> {
  const idPrefix = prefix.trim();
  if (!PREFIX_RE.test(idPrefix)) throw bad('ID prefix must be 1-10 letters or digits, start with a letter, and end with "-" (for example BM-).');
  const cfg = await loadBookmarksConfig(p);
  const next = { ...cfg, idPrefix };
  await p.writeText([BOOKMARKS_CONFIG_FILE], JSON.stringify(next, null, 2));
  return next;
}

/** Hands out the next bookmark ID and advances the counter. The bookmark itself lives only in the note's own
 * Markdown (see shared/bookmarks.ts) — there is no separate bookmark record on the server, just this counter. */
export async function allocateBookmarkId(p: Storage): Promise<string> {
  const cfg = await loadBookmarksConfig(p);
  const id = `${cfg.idPrefix}${cfg.nextNumber}`;
  await p.writeText([BOOKMARKS_CONFIG_FILE], JSON.stringify({ ...cfg, nextNumber: cfg.nextNumber + 1 }, null, 2));
  return id;
}
