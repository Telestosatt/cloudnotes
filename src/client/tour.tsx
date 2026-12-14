import { useCallback, useEffect, useLayoutEffect, useState } from 'react';

const KEY = 'cn-tour';

/** True once the tour was finished or skipped in this browser. */
export function tourSeen(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return true; // no storage: never nag
  }
}
export function markTourSeen() {
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    /* ignore */
  }
}

interface Step {
  /** CSS selector of what the step points at; none = a centred card. */
  target?: string;
  title: string;
  text: string;
}

const STEPS: Step[] = [
  { title: 'Welcome to CloudNotes', text: 'Your notes live in your own cloud storage. This 30-second tour shows where things are. You can skip it at any time.' },
  { target: '.sidebar', title: 'Folders', text: 'Your folders. Click one to see its notes. Right here you can also create, rename and move folders.' },
  { target: '.listpane[aria-label="Notes"]', title: 'Your notes', text: 'The notes of the open folder. Start a new one with the New Note button; hover a note for its details.' },
  { target: '.editor', title: 'The editor', text: 'Notes open here, in Display mode first so nothing changes by accident. Switch to Edit mode to write.' },
  { target: '[data-testid="sync-chip"]', title: 'Sync status', text: 'Shows that your cloud storage is connected. Click it to see when notes were last read and what waits to be saved.' },
  { target: '.theme-switch', title: 'Three themes', text: 'Obsidian, Midnight and Daylight. Pick the one that is easiest on your eyes.' },
  { title: 'Two keys worth knowing', text: 'Press Ctrl+K for the command palette (run anything, jump to any note) and ? for the list of all keyboard shortcuts.' },
];

const visible = (sel?: string): HTMLElement | null => {
  if (!sel) return null;
  const el = document.querySelector<HTMLElement>(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width > 8 && r.height > 8 ? el : null;
};

/** The tour only makes sense when the real layout is on screen (at least one of its targets is visible). */
export const tourCanRun = () => STEPS.some((s) => visible(s.target));

/**
 * First-run tour: a dimmed page with a spotlight on one part of the app at a time. Steps whose part is not on screen
 * (a collapsed pane, a narrow window) are left out. Esc, Skip and Done all end it for good.
 */
export function Tour({ onClose }: { onClose: () => void }) {
  const [steps] = useState(() => STEPS.filter((s) => !s.target || visible(s.target)));
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const step = steps[i]!;
  const last = i === steps.length - 1;

  const measure = useCallback(() => {
    const el = visible(step.target);
    setRect(el ? el.getBoundingClientRect() : null);
  }, [step]);
  useLayoutEffect(measure, [measure]);
  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (last) onClose();
        else setI((n) => n + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        setI((n) => Math.max(0, n - 1));
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [last, onClose]);

  // Where the card goes: beside the spotlight when there is room, else centred.
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const W = Math.min(340, vw - 24);
  let style: React.CSSProperties = { width: W, left: Math.max(12, (vw - W) / 2), top: Math.max(12, vh / 2 - 90) };
  if (rect) {
    const right = rect.right + 16;
    const below = rect.bottom + 16;
    if (right + W <= vw - 12) style = { width: W, left: right, top: Math.max(12, Math.min(rect.top, vh - 230)) };
    else if (rect.left - W - 16 >= 12) style = { width: W, left: rect.left - W - 16, top: Math.max(12, Math.min(rect.top, vh - 230)) };
    else style = { width: W, left: Math.max(12, Math.min(rect.left, vw - W - 12)), top: Math.min(below, vh - 230) };
  }

  return (
    <div className="tour-layer" data-testid="tour" role="dialog" aria-modal="true" aria-label="Welcome tour">
      {rect ? (
        <div className="tour-spot" style={{ left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12 }} />
      ) : (
        <div className="tour-dim" />
      )}
      <div className="tour-card" style={style}>
        <div className="tour-step">Step {i + 1} of {steps.length}</div>
        <h3>{step.title}</h3>
        <p>{step.text}</p>
        <div className="tour-actions">
          <button type="button" data-testid="tour-skip" onClick={onClose}>{last ? 'Close' : 'Skip tour'}</button>
          <span className="tour-spacer" />
          {i > 0 && (
            <button type="button" onClick={() => setI((n) => n - 1)}>Back</button>
          )}
          <button type="button" className="btn-accent" data-testid="tour-next" onClick={() => (last ? onClose() : setI((n) => n + 1))}>
            {last ? 'Done' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}
