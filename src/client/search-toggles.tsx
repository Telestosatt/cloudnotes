import { useEffect, useRef, useState } from 'react';
import type { SearchOpts } from '../shared/search';

type Key = keyof SearchOpts;
const TOGGLES: { key: Key; name: string; short: string; tip: string }[] = [
  { key: 'matchCase', name: 'Match case', short: 'Case', tip: 'Match case: capitals must match' },
  { key: 'wholeWords', name: 'Whole words', short: 'Whole', tip: 'Whole words: not a part of a longer word' },
  { key: 'eachWord', name: 'Each word', short: 'Each', tip: 'Each word: look for every word on its own, not as one phrase' },
];

/** Which toggles are on, in words ("Match case, Whole words"); empty when none is. */
export const optsText = (o: SearchOpts) => TOGGLES.filter((t) => o[t.key]).map((t) => t.name).join(', ');

function Icon({ k }: { k: Key }) {
  if (k === 'matchCase') return <span className="st-ic">Aa</span>;
  if (k === 'wholeWords') return <span className="st-ic st-ab">ab</span>;
  return (
    <span className="st-ic st-ew">
      <b>a</b>
      <b>b</b>
    </span>
  );
}

/**
 * The three search toggles: Match case, Whole words, Each word (all off = one phrase, capitals ignored, matched anywhere).
 * Hover shows a tooltip; on touch a short label appears for a moment after a tap. `labels` writes the short names next to the icons.
 */
export function SearchToggles({ value, onChange, labels = false, testId = 'search-toggles' }: { value: SearchOpts; onChange: (next: SearchOpts) => void; labels?: boolean; testId?: string }) {
  const [flash, setFlash] = useState('');
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const tap = (t: (typeof TOGGLES)[number], touch: boolean) => {
    const on = !value[t.key];
    onChange({ ...value, [t.key]: on });
    if (touch) {
      setFlash(`${t.name}: ${on ? 'on' : 'off'}`);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setFlash(''), 1500);
    }
  };
  return (
    <div className="st-group" role="group" aria-label="Search options" data-testid={testId}>
      {TOGGLES.map((t) => (
        <button
          key={t.key}
          type="button"
          className={`st-btn ${value[t.key] ? 'on' : ''}`}
          aria-pressed={value[t.key]}
          aria-label={t.name}
          title={t.tip}
          data-testid={`st-${t.key}`}
          onClick={(e) => tap(t, e.detail === 0 || (e.nativeEvent as PointerEvent).pointerType === 'touch')}
        >
          <Icon k={t.key} />
          {labels && <span className="st-lbl">{t.short}</span>}
        </button>
      ))}
      {flash && (
        <span className="st-flash" role="status">
          {flash}
        </span>
      )}
    </div>
  );
}
