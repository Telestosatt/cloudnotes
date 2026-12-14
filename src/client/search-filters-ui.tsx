import React, { useEffect, useState } from 'react';
import {
  BIGGER_CHOICES, CHANGED_CHOICES, FOUND_IN_CHOICES, NO_FILTERS, ageParts, daysFrom, differs, mbFrom, sizeParts, uncountedText,
  type AgeUnit, type FoundIn, type SearchFilters, type SizeUnit,
} from '../shared/search-filters';

/**
 * The filter chips under a search box. The same component serves the note-list search and the search over all notes.
 * `hereLabel` is what "Where: here" means in that place (a folder name); leave `showWhere` off where it makes no sense.
 */
export function FilterChips({
  value,
  onChange,
  defaults = NO_FILTERS,
  showWhere,
  hereLabel,
  uncounted = 0,
  testId = 'filter-chips',
  lead,
}: {
  value: SearchFilters;
  onChange: (f: SearchFilters) => void;
  defaults?: SearchFilters;
  showWhere: boolean;
  hereLabel: string;
  uncounted?: number;
  testId?: string;
  /** Put first in the row of chips (the search toggles on a narrow screen). */
  lead?: React.ReactNode;
}) {
  const set = <K extends keyof SearchFilters>(k: K, v: SearchFilters[K]) => onChange({ ...value, [k]: v });
  const chip = (on: boolean) => `sf-chip${on ? ' on' : ''}`;
  // "Custom…" in Bigger than: a number and KB / MB. It stays open while it is being typed, even when the number is empty.
  const isPreset = BIGGER_CHOICES.some((c) => c.mb === value.biggerMb);
  const [custom, setCustom] = useState(!isPreset);
  const [size, setSize] = useState(() => sizeParts(value.biggerMb));
  const typed = Number(size.n);
  useEffect(() => {
    // the filters were cleared from outside (Clear filters): forget the typed size too
    if (value.biggerMb === 0 && typed > 0) {
      setSize({ n: '', unit: size.unit });
      setCustom(false);
    }
  }, [value.biggerMb]); // eslint-disable-line react-hooks/exhaustive-deps
  // "Custom…" in Changed: a number and Days / Weeks / Months / Years, the same way
  const isAgePreset = CHANGED_CHOICES.some((c) => c.days === value.changedDays);
  const [ageCustom, setAgeCustom] = useState(!isAgePreset);
  const [age, setAge] = useState(() => ageParts(value.changedDays));
  useEffect(() => {
    if (value.changedDays === 0 && Number(age.n) > 0) {
      setAge({ n: '', unit: age.unit });
      setAgeCustom(false);
    }
  }, [value.changedDays]); // eslint-disable-line react-hooks/exhaustive-deps
  const showAgeCustom = ageCustom || !isAgePreset;
  const setCustomAge = (n: string, unit: AgeUnit) => {
    setAge({ n, unit });
    set('changedDays', daysFrom(n.trim() === '' ? NaN : Number(n), unit));
  };
  const showCustom = custom || !isPreset;
  const setCustomSize = (n: string, unit: SizeUnit) => {
    setSize({ n, unit });
    set('biggerMb', mbFrom(n.trim() === '' ? NaN : Number(n), unit));
  };
  return (
    <div className="sf" data-testid={testId}>
      <div className="sf-row" role="group" aria-label="Search filters">
        {lead}
        {showWhere && (
          <label className={chip(value.where !== defaults.where)}>
            <span>Where</span>
            <select aria-label="Where to search" value={value.where} onChange={(e) => set('where', e.target.value as SearchFilters['where'])}>
              <option value="here">{hereLabel}</option>
              <option value="all">All folders</option>
            </select>
          </label>
        )}
        <label className={chip(value.foundIn !== 'everything')}>
          <span>Found in</span>
          <select aria-label="Found in" value={value.foundIn} onChange={(e) => set('foundIn', e.target.value as FoundIn)}>
            {FOUND_IN_CHOICES.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </label>
        <button type="button" className={chip(value.hasFiles)} aria-pressed={value.hasFiles} onClick={() => set('hasFiles', !value.hasFiles)}>
          Has files
        </button>
        <label className={chip(value.changedDays > 0)}>
          <span>Changed</span>
          <select
            aria-label="Changed in the last"
            value={showAgeCustom ? 'custom' : value.changedDays}
            onChange={(e) => {
              if (e.target.value === 'custom') {
                setAgeCustom(true);
                if (value.changedDays > 0 && age.n === '') setAge(ageParts(value.changedDays));
                else if (age.n !== '') setCustomAge(age.n, age.unit);
              } else {
                setAgeCustom(false);
                setAge({ n: '', unit: age.unit });
                set('changedDays', Number(e.target.value));
              }
            }}
          >
            {CHANGED_CHOICES.map((c) => (
              <option key={c.days} value={c.days}>{c.label}</option>
            ))}
            <option value="custom">Custom…</option>
          </select>
        </label>
        {showAgeCustom && (
          <span className={chip(value.changedDays > 0)} data-testid="filter-changed-custom">
            <span>Last</span>
            <input
              type="number"
              className="sf-num"
              aria-label="Changed in the last (number)"
              inputMode="numeric"
              min="1"
              step="1"
              placeholder="Number"
              value={age.n}
              onChange={(e) => setCustomAge(e.target.value, age.unit)}
            />
            <select aria-label="Changed in the last (unit)" value={age.unit} onChange={(e) => setCustomAge(age.n, e.target.value as AgeUnit)}>
              <option value="days">days</option>
              <option value="weeks">weeks</option>
              <option value="months">months</option>
              <option value="years">years</option>
            </select>
          </span>
        )}
        <label className={chip(value.biggerMb > 0)}>
          <span>Bigger than</span>
          <select
            aria-label="Bigger than"
            value={showCustom ? 'custom' : value.biggerMb}
            onChange={(e) => {
              if (e.target.value === 'custom') {
                setCustom(true);
                if (value.biggerMb > 0 && size.n === '') setSize(sizeParts(value.biggerMb));
                else if (size.n !== '') setCustomSize(size.n, size.unit);
              } else {
                setCustom(false);
                setSize({ n: '', unit: size.unit });
                set('biggerMb', Number(e.target.value));
              }
            }}
          >
            {BIGGER_CHOICES.map((c) => (
              <option key={c.mb} value={c.mb}>{c.label}</option>
            ))}
            <option value="custom">Custom…</option>
          </select>
        </label>
        {showCustom && (
          <span className={chip(value.biggerMb > 0)} data-testid="filter-bigger-custom">
            <input
              type="number"
              className="sf-num"
              aria-label="Bigger than (size)"
              inputMode="decimal"
              min="0"
              step="any"
              placeholder="Size"
              value={size.n}
              onChange={(e) => setCustomSize(e.target.value, size.unit)}
            />
            <select aria-label="Bigger than (unit)" value={size.unit} onChange={(e) => setCustomSize(size.n, e.target.value as SizeUnit)}>
              <option value="KB">KB</option>
              <option value="MB">MB</option>
            </select>
          </span>
        )}
        <button type="button" className={chip(value.starred)} aria-pressed={value.starred} onClick={() => set('starred', !value.starred)}>
          ★ Starred
        </button>
        {differs(value, defaults) && (
          <button type="button" className="sf-clear" onClick={() => onChange({ ...defaults })}>
            Clear filters
          </button>
        )}
      </div>
      {uncounted > 0 && (value.hasFiles || value.biggerMb > 0) && <div className="hint sf-note" data-testid="filter-uncounted">{uncountedText(uncounted)}</div>}
    </div>
  );
}
