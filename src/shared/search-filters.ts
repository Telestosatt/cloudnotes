/**
 * Filters that narrow a search (used by both the note-list search and the search over all notes). Pure functions over
 * the search results; the same chips and the same code serve both.
 */
import type { MatchKind, SearchHit, SearchRecord } from './search';

export type FoundIn = 'everything' | MatchKind;
export interface SearchFilters {
  /** 'here' = only the folder (and below) that is open; 'all' = every folder. */
  where: 'here' | 'all';
  foundIn: FoundIn;
  /** Only notes that have files (pictures, audio, attachments). */
  hasFiles: boolean;
  /** Only notes saved in the last N days (0 = any time). */
  changedDays: number;
  /** Only notes bigger than N megabytes, text and files together (0 = any size). */
  biggerMb: number;
  starred: boolean;
}

export const NO_FILTERS: SearchFilters = { where: 'here', foundIn: 'everything', hasFiles: false, changedDays: 0, biggerMb: 0, starred: false };

export const FOUND_IN_CHOICES: { id: FoundIn; label: string }[] = [
  { id: 'everything', label: 'Everything' },
  { id: 'title', label: 'Title' },
  { id: 'id', label: 'ID' },
  { id: 'bookmark', label: 'Bookmarks' },
  { id: 'caption', label: 'Captions' },
  { id: 'body', label: 'Text' },
];
export const CHANGED_CHOICES: { days: number; label: string }[] = [
  { days: 0, label: 'Any time' },
  { days: 1, label: 'Last day' },
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 365, label: 'Last year' },
];
export const BIGGER_CHOICES: { mb: number; label: string }[] = [
  { mb: 0, label: 'Any size' },
  { mb: 0.1, label: '100 KB' },
  { mb: 1, label: '1 MB' },
  { mb: 10, label: '10 MB' },
  { mb: 100, label: '100 MB' },
];

export type SizeUnit = 'KB' | 'MB';
/** A size typed as a number and a unit, in megabytes (what the filter stores); 0 when the number is empty or not above zero. */
export const mbFrom = (n: number, unit: SizeUnit): number => (Number.isFinite(n) && n > 0 ? (unit === 'KB' ? n / 1024 : n) : 0);
/** The number and unit that show a stored size best (under 1 MB in KB, otherwise MB), without float noise. */
export function sizeParts(mb: number): { n: string; unit: SizeUnit } {
  if (!(mb > 0)) return { n: '', unit: 'MB' };
  const kb = mb < 1;
  const v = kb ? mb * 1024 : mb;
  return { n: String(Math.round(v * 100) / 100), unit: kb ? 'KB' : 'MB' };
}

export type AgeUnit = 'days' | 'weeks' | 'months' | 'years';
/** A time typed as a number and a unit, in days (what the filter stores); 0 when the number is empty or not above zero. A month is 30 days, a year 365. */
export const daysFrom = (n: number, unit: AgeUnit): number => {
  if (!Number.isFinite(n) || n <= 0) return 0;
  const per: Record<AgeUnit, number> = { days: 1, weeks: 7, months: 30, years: 365 };
  return Math.max(1, Math.round(n * per[unit]));
};
/** The number and unit that show a stored number of days best (whole years, months, weeks when they fit exactly, otherwise days). */
export function ageParts(days: number): { n: string; unit: AgeUnit } {
  if (!(days > 0)) return { n: '', unit: 'days' };
  if (days % 365 === 0) return { n: String(days / 365), unit: 'years' };
  if (days % 30 === 0) return { n: String(days / 30), unit: 'months' };
  if (days % 7 === 0) return { n: String(days / 7), unit: 'weeks' };
  return { n: String(days), unit: 'days' };
}

/** True when a filter other than "Where" is set (Where is a scope, not a narrowing). */
export const narrows = (f: SearchFilters, defaults: SearchFilters = NO_FILTERS) =>
  f.foundIn !== defaults.foundIn || f.hasFiles || f.changedDays > 0 || f.biggerMb > 0 || f.starred;
/** True when anything differs from the starting state (shows "Clear"). */
export const differs = (f: SearchFilters, defaults: SearchFilters = NO_FILTERS) => narrows(f, defaults) || f.where !== defaults.where;

/** How many filters are set (each of Where, Found in, Has files, Changed, Bigger than, Starred that differs from the start). */
export const activeCount = (f: SearchFilters, defaults: SearchFilters = NO_FILTERS) =>
  [f.where !== defaults.where, f.foundIn !== defaults.foundIn, f.hasFiles, f.changedDays > 0, f.biggerMb > 0, f.starred].filter(Boolean).length;

export interface Filtered<T> {
  results: T[];
  /** Notes the size / files filters could not judge because their files were never counted. They are left out. */
  uncounted: number;
}

const MB = 1024 * 1024;

/** Keeps the results that pass every set filter. `now` is passed in so the result is repeatable. */
export function applyFilters<T extends { rec: SearchRecord; hit: SearchHit }>(results: T[], f: SearchFilters, now: number): Filtered<T> {
  const cut = f.changedDays > 0 ? now - f.changedDays * 86_400_000 : 0;
  let uncounted = 0;
  const out: T[] = [];
  for (const r of results) {
    const { rec, hit } = r;
    if (f.starred && !rec.starred) continue;
    if (f.foundIn !== 'everything' && !hit.kinds.includes(f.foundIn)) continue;
    if (cut && !(Date.parse(rec.updated) >= cut)) continue;
    if (f.hasFiles || f.biggerMb > 0) {
      const counted = rec.textBytes !== undefined && rec.mediaBytes !== undefined;
      if (f.hasFiles && !((rec.mediaBytes ?? 0) > 0)) {
        if (!counted) uncounted++;
        continue;
      }
      if (f.biggerMb > 0) {
        const bytes = (rec.textBytes ?? 0) + (rec.mediaBytes ?? 0);
        if (!(bytes > f.biggerMb * MB)) {
          if (!counted) uncounted++;
          continue;
        }
      }
    }
    out.push(r);
  }
  return { results: out, uncounted };
}

/** "3 notes not counted yet, so the Files / Size filter may miss them." */
export const uncountedText = (n: number) => (n > 0 ? `${n} ${n === 1 ? 'note is' : 'notes are'} not counted yet, so the Files / Size filter may miss ${n === 1 ? 'it' : 'them'}.` : '');
