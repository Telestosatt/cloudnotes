/** Lets the Settings window see and drive the search index that the notes workspace owns. */
import type { IndexStatus } from './use-search-index';

export interface IndexControl {
  status: IndexStatus;
  /** Reads only what changed. */
  update: () => void;
  /** Throws the saved copy away and reads every note again. */
  rebuild: () => void;
}

let current: IndexControl | null = null;
const subs = new Set<() => void>();

export const indexControl = {
  get: () => current,
  set(c: IndexControl | null) {
    current = c;
    subs.forEach((f) => f());
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => void subs.delete(f);
  },
};
