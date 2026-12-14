import { useEffect, useState } from 'react';

/**
 * Display mode on a long note: a thin line along the top of the note and "42% · 3 min left" in the corner. It sits on
 * the screen (position: fixed, placed from the scrolling area's rectangle), so the layout of the note never changes.
 */
export function ReadingProgress({ words, resetKey, line = true, label = true }: { words: number; resetKey: string; /** the thin line along the top */ line?: boolean; /** the "42% · 3 min left" label */ label?: boolean }) {
  const [m, setM] = useState<{ pct: number; left: number; top: number; width: number; bottom: number } | null>(null);
  useEffect(() => {
    const el = document.querySelector<HTMLElement>('.editor-scroll');
    if (!el) return;
    const measure = () => {
      const max = el.scrollHeight - el.clientHeight;
      if (max < 60) return setM(null); // fits on the screen: nothing to track
      const r = el.getBoundingClientRect();
      setM({ pct: Math.max(0, Math.min(1, el.scrollTop / max)), left: r.left, top: r.top, width: r.width, bottom: r.bottom });
    };
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [resetKey, words]);
  if (!m) return null;
  const pct = Math.round(m.pct * 100);
  const minLeft = Math.ceil((words * (1 - m.pct)) / 200);
  return (
    <>
      {line && (
      <div className="read-line" data-testid="read-line" role="progressbar" aria-label="Reading progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} style={{ left: m.left, top: m.top, width: m.width }}>
        <i style={{ width: `${pct}%` }} />
      </div>
      )}
      {label && (
      <div className="read-pill" data-testid="read-pill" style={{ left: m.left + m.width - 16, top: m.bottom - 16 }}>
        {pct >= 99 ? 'Finished' : minLeft <= 0 ? `${pct}%` : `${pct}% · ${minLeft} min left`}
      </div>
      )}
    </>
  );
}
