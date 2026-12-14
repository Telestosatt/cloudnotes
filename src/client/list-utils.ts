import { makeSnippet } from '../shared/snippet';
import { type IndexNote } from './api';

/** Folds freshly scanned notes into the index, keeping titles we already know (folder names hold a sanitized title). */
export function mergeIndex(prev: Record<string, IndexNote>, found: Record<string, IndexNote>): Record<string, IndexNote> {
  const next = { ...prev };
  for (const [id, n] of Object.entries(found)) next[id] = { ...n, title: prev[id]?.title ?? n.title };
  return next;
}

export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function fmtDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export const snippetOf = (body: string) => makeSnippet(body);

export const parentOf = (path: string) => path.split('/').slice(0, -1).join('/');

/** Re-bases `path` after `from` was renamed/moved to `to` (or deleted when `to` is null). */
export function remap(path: string, from: string, to: string | null): string | null {
  if (path === from) return to;
  if (path.startsWith(from + '/')) return to === null ? null : to + path.slice(from.length);
  return path;
}

/** What the middle pane lists: one folder, or notes gathered from every folder. */
export type ListView = 'folder' | 'favorites' | 'saved' | 'opened' | 'all' | 'trash';
