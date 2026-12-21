import { useEffect, useRef, useState, type RefObject } from 'react';
import { SortArrowIcon, SortCreatedIcon, SortSizeIcon, SortTitleIcon, SortUpdatedIcon } from './icons';
import { activeCount, type SearchFilters } from '../shared/search-filters';
import type { SearchOpts } from '../shared/search';
import type { Settings } from '../shared/settings';
import { FilterChips } from './search-filters-ui';
import { SearchToggles } from './search-toggles';

/** A small popup is closed by a tap outside it, by Escape, or by its button. Escape is taken before the search box can clear itself. */
function useDismiss(open: boolean, close: () => void, inside: RefObject<HTMLElement>[]) {
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (inside.some((r) => r.current?.contains(e.target as Node))) return;
      close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * The row under the note-list search box: a "Filters" button (the chips open in a popup over the list, so the list keeps its room)
 * and the three search toggles (Case, Whole, Each) on the right, so the box itself has its whole width.
 */
export function ListFilterRow({
  filters,
  onFilters,
  showWhere,
  hereLabel,
  uncounted,
  opts,
  onOpts,
}: {
  filters: SearchFilters;
  onFilters: (f: SearchFilters) => void;
  showWhere: boolean;
  hereLabel: string;
  uncounted: number;
  opts: SearchOpts;
  onOpts: (o: SearchOpts) => void;
}) {
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useDismiss(open, () => setOpen(false), [pop, btn]);
  const n = activeCount(filters);
  return (
    <div className="list-fr" ref={row}>
      <button
        ref={btn}
        type="button"
        className={`sf-chip list-fbtn${n > 0 ? ' on' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="list-filters-btn"
        onClick={() => setOpen((o) => !o)}
      >
        Filters{n > 0 && <> · <em>{n} on</em></>} <span aria-hidden="true">▾</span>
      </button>
      <SearchToggles value={opts} onChange={onOpts} testId="list-toggles" />
      {open && (
        <div className="list-fpop" role="dialog" aria-label="Search filters" ref={pop}>
          <FilterChips value={filters} onChange={onFilters} showWhere={showWhere} hereLabel={hereLabel} uncounted={uncounted} testId="list-filters" />
        </div>
      )}
    </div>
  );
}

const SORT_NAMES: Record<Settings['noteSort'], string> = { title: 'Title', updated: 'Updated', created: 'Created', size: 'Size' };
const SORT_CHOICES: { by: Settings['noteSort']; label: string }[] = [
  { by: 'title', label: 'Title' },
  { by: 'updated', label: 'Last updated' },
  { by: 'created', label: 'Created' },
  { by: 'size', label: 'Size' },
];

const SORT_ICONS: Record<Settings['noteSort'], () => JSX.Element> = {
  title: () => <SortTitleIcon />,
  updated: () => <SortUpdatedIcon />,
  created: () => <SortCreatedIcon />,
  size: () => <SortSizeIcon />,
};

/** The sort button next to the search box: an icon for what the list is sorted by plus an arrow (↓ the usual order, ↑ turned around), and its menu: Sort by, Order, and back to the Settings order. */
export function SortMenu({
  by,
  reverse,
  orderLabels,
  changed,
  note,
  onBy,
  onReverse,
  onReset,
}: {
  by: Settings['noteSort'];
  reverse: boolean;
  orderLabels: Record<Settings['noteSort'], [string, string]>;
  /** The order on screen differs from the one in Settings. */
  changed: boolean;
  /** A line at the top of the menu (a folder search shows its best matches first, whatever the order). */
  note?: string;
  onBy: (by: Settings['noteSort']) => void;
  onReverse: (reverse: boolean) => void;
  onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  useDismiss(open, () => setOpen(false), [wrap]);
  const order = orderLabels[by][reverse ? 1 : 0];
  return (
    <span className="list-sort-wrap" ref={wrap} data-testid="list-sort">
      <button
        type="button"
        className={`list-sort-btn${changed ? ' changed' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Sort: ${SORT_NAMES[by]}, ${order}`}
        title={note ? `${note}. Sort: ${SORT_NAMES[by]}, ${order}` : `Sort: ${SORT_NAMES[by]}, ${order}`}
        data-testid="sort-btn"
        data-sort-by={by}
        data-sort-dir={reverse ? 'reverse' : 'usual'}
        onClick={() => setOpen((o) => !o)}
      >
        {SORT_ICONS[by]()}
        <SortArrowIcon up={reverse} />
      </button>
      {open && (
        <div className="list-sort-menu" role="menu" data-testid="sort-menu">
          {note && (
            <div className="lsm-note" data-testid="sort-note">
              {note}
            </div>
          )}
          <div className="lsm-label">Sort by</div>
          {SORT_CHOICES.map((c) => (
            <button key={c.by} type="button" role="menuitemradio" aria-checked={by === c.by} className={`lsm-item${by === c.by ? ' cur' : ''}`} data-sort={c.by} onClick={() => onBy(c.by)}>
              <span>{c.label}</span>
              <span aria-hidden="true">{by === c.by ? '✓' : ''}</span>
            </button>
          ))}
          <div className="lsm-label">Order</div>
          {[0, 1].map((i) => (
            <button key={i} type="button" role="menuitemradio" aria-checked={(reverse ? 1 : 0) === i} className={`lsm-item${(reverse ? 1 : 0) === i ? ' cur' : ''}`} data-order={i ? 'reverse' : 'usual'} onClick={() => onReverse(i === 1)}>
              <span>
                {i ? '↑' : '↓'} {orderLabels[by][i]}
              </span>
              <span aria-hidden="true">{(reverse ? 1 : 0) === i ? '✓' : ''}</span>
            </button>
          ))}
          {changed && (
            <button type="button" className="lsm-item lsm-reset" data-testid="sort-reset" onClick={onReset}>
              <span>↺ Back to the Settings order</span>
              <span />
            </button>
          )}
        </div>
      )}
    </span>
  );
}
