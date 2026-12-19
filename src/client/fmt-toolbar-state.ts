import { useEffect, useState } from 'react';

/** The Aa button folds and opens the formatting toolbar. On a big screen each mode remembers the last choice on this device. */
export type FmtDesk = { display: boolean; edit: boolean };

const KEY = 'cn-fmt-desk';
/** First time: folded in Display mode (nothing to format there), open in Edit mode. */
const DEFAULTS: FmtDesk = { display: false, edit: true };

export function readFmtDesk(): FmtDesk {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<FmtDesk> | null;
    return { display: typeof v?.display === 'boolean' ? v.display : DEFAULTS.display, edit: typeof v?.edit === 'boolean' ? v.edit : DEFAULTS.edit };
  } catch {
    return { ...DEFAULTS };
  }
}

export function writeFmtDesk(next: FmtDesk): FmtDesk {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: the choice still holds until the app is closed */
  }
  return next;
}

/** The same small-screen test the style sheet uses (phones, and short touch screens): the toolbar choice is per note there, as before. */
const COMPACT = '(max-width: 680px), ((max-height: 500px) and (pointer: coarse))';
export function useCompactScreen(): boolean {
  const get = () => typeof window.matchMedia === 'function' && window.matchMedia(COMPACT).matches;
  const [on, setOn] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(COMPACT);
    const f = () => setOn(mq.matches);
    mq.addEventListener?.('change', f);
    return () => mq.removeEventListener?.('change', f);
  }, []);
  return on;
}
