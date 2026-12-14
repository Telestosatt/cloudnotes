/**
 * What Settings > Storage reads: the search index's records and the "count the uncounted notes" action, both owned by
 * the workspace. The workspace registers them; Settings (which lives outside the workspace) subscribes.
 */
import { useSyncExternalStore } from 'react';
import type { StorageRecord } from '../shared/storage-overview';

export interface StorageSource {
  records: readonly StorageRecord[];
  rootLabel: string;
  /** Progress of a count that is running, or null. */
  counting: { done: number; total: number } | null;
  /** Reads every note whose files were never counted (the whole app, not one folder). */
  countAll: () => void;
}
let source: StorageSource | null = null;
const listeners = new Set<() => void>();
export const setStorageSource = (s: StorageSource | null) => {
  source = s;
  listeners.forEach((l) => l());
};
export const useStorageSource = (): StorageSource | null =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => source,
  );
