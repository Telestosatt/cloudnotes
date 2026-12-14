import { useCallback, useState, useSyncExternalStore } from 'react';
import { NO_SEARCH_OPTS, type SearchOpts } from '../shared/search';

/**
 * The search toggles (Match case, Whole words, Each word).
 *
 * By default they are off whenever a search starts. With the Settings choice "Remember on this device" the last
 * toggles are kept in this browser only (never synced, erased at logout) and every search box shares them.
 */
const KEY = 'cn-search-opts';
const listeners = new Set<() => void>();

function sane(v: unknown): SearchOpts {
  const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return { matchCase: r.matchCase === true, wholeWords: r.wholeWords === true, eachWord: r.eachWord === true };
}
let current: SearchOpts = (() => {
  try {
    return sane(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return NO_SEARCH_OPTS;
  }
})();

const same = (a: SearchOpts, b: SearchOpts) => a.matchCase === b.matchCase && a.wholeWords === b.wholeWords && a.eachWord === b.eachWord;
export function writeSearchOpts(next: SearchOpts) {
  if (same(next, current)) return;
  current = sane(next);
  try {
    if (same(current, NO_SEARCH_OPTS)) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* storage full or blocked: the toggles still work until the page closes */
  }
  listeners.forEach((l) => l());
}
export function clearSearchOpts() {
  writeSearchOpts(NO_SEARCH_OPTS);
}

/** [toggles, change them, set them back to off]. `remember`: the shared, remembered toggles; otherwise a private copy that starts off. */
export function useSearchOpts(remember: boolean): [SearchOpts, (next: SearchOpts) => void, () => void] {
  const stored = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
  const [local, setLocal] = useState<SearchOpts>(NO_SEARCH_OPTS);
  const resetLocal = useCallback(() => setLocal(NO_SEARCH_OPTS), []);
  return remember ? [stored, writeSearchOpts, () => undefined] : [local, setLocal, resetLocal];
}
