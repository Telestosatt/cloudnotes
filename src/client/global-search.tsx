import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkIcon } from './icons';
import { useSettings } from './settings';
import { FilterChips } from './search-filters-ui';
import { NO_FILTERS, applyFilters, narrows, type SearchFilters } from '../shared/search-filters';
import { clearRecentSearches, readRecentSearches, rememberSearch } from './recent-searches';
import { excerptAround, findTerms, highlightParts, searchNotes, type MatchOpts, type MatchKind, type SearchHit, type SearchOpts, type SearchRecord } from '../shared/search';
import { optsText, SearchToggles } from './search-toggles';
import { useSearchOpts } from './search-opts';
import { indexedText } from './use-search-index';
import { lastOf } from './ui-common';
import { StarIcon } from './folder-nav';

const HIT_LABEL: Record<MatchKind, string> = { title: 'Title', id: 'ID', bookmark: 'Bookmark', caption: 'Caption', body: 'Body' };

/** How many matching bookmarks are listed under one result. */
const HIT_BOOKMARKS = 3;

/** A result found only through a bookmark opens at that bookmark; one whose title or ID matched opens at the top. */
const jumpTarget = (hit: SearchHit) => (hit.bookmarks.length > 0 && !hit.kinds.includes('title') && !hit.kinds.includes('id') ? hit.bookmarks[0]!.id : undefined);

/** What matched in a note: a small badge per place (Title, ID, Caption, Body) and a short excerpt with the words in bold. */
export function HitLines({ hit, words, snippet, mo }: { hit: SearchHit; words: string[]; snippet: string; mo?: MatchOpts }) {
  const bold = (text: string) =>
    highlightParts(text, words, mo).map((p, i) => (p.hit ? <mark key={i} className="hit-mark">{p.text}</mark> : <React.Fragment key={i}>{p.text}</React.Fragment>));
  const textual = hit.kinds.filter((k) => k === 'caption' || k === 'body');
  return (
    <>
      <div className="hit-badges">
        {hit.kinds.map((k) => (
          <span key={k} className={`hit-badge hit-${k}`}>{HIT_LABEL[k]}</span>
        ))}
      </div>
      {hit.bookmarks.slice(0, HIT_BOOKMARKS).map((b) => (
        <div key={b.id} className="card-snippet hit-line hit-bm-line">
          <BookmarkIcon /> {bold(b.label || b.id)} <span className="mono hit-bm-id">{b.id}</span>
        </div>
      ))}
      {hit.kinds.includes('caption') && hit.captionExcerpt && <div className="card-snippet hit-line"><span className="hit-tag">Caption</span> {bold(excerptAround(hit.captionExcerpt, words, 150, mo))}</div>}
      {hit.kinds.includes('body') && hit.bodyExcerpt && <div className="card-snippet hit-line">{bold(hit.bodyExcerpt)}</div>}
      {textual.length === 0 && hit.bookmarks.length === 0 && snippet && <div className="card-snippet">{snippet}</div>}
    </>
  );
}

/** How results are ranked, shown on hover; tapping pins it open for touch screens, where there's no hover. */
function SearchRankInfo() {
  const [pinned, setPinned] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setPinned(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPinned(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [pinned]);
  return (
    <span className={`search-info ${pinned ? 'pinned' : ''}`} ref={ref}>
      <button type="button" className="info-btn" aria-label="How results are ranked" aria-expanded={pinned} onClick={() => setPinned((v) => !v)}>
        ⓘ
      </button>
      <span className="search-info-tip" role="note">
        Ranked best match first: title, then ID, then a bookmark name, then a picture/file caption, then body text. Every word you type must appear somewhere in the note. Ties are broken by newest first. A note found only through a bookmark opens at that bookmark; click a listed bookmark to jump to it.
      </span>
    </span>
  );
}

/** Search over every note in CloudNotes (all folders). Arrow keys pick a result, Enter opens it, Esc closes. */
const GLOBAL_FILTERS: SearchFilters = { ...NO_FILTERS, where: 'all' };

export function GlobalSearch({
  records,
  status,
  rootLabel,
  currentFolder,
  onClose,
  onOpen,
}: {
  records: SearchRecord[];
  status: { phase: string; done: number; total: number; count: number; bookmarks: number };
  rootLabel: string;
  /** The folder that is open now: "Where" can narrow the search to it. */
  currentFolder: string;
  onClose: () => void;
  /** `bookmark`: open the note at this bookmark instead of at the first match of the words. */
  onOpen: (id: string, term: string, bookmark?: string, opts?: SearchOpts) => void;
}) {
  const [text, setText] = useState('');
  // a note opened from here finds the same way; closing the window drops them (unless Settings say to remember them)
  const [opts, setOpts] = useSearchOpts(useSettings().searchOptions === 'remember');
  const mo = useMemo<MatchOpts>(() => ({ matchCase: opts.matchCase, wholeWords: opts.wholeWords }), [opts.matchCase, opts.wholeWords]);
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  const words = useMemo(() => findTerms(text, opts.eachWord, opts.matchCase), [text, opts.eachWord, opts.matchCase]);
  const [filters, setFilters] = useState<SearchFilters>(GLOBAL_FILTERS);
  const [recent, setRecent] = useState<string[]>(() => readRecentSearches());
  const filtered = useMemo(
    () => applyFilters(searchNotes(records, text, filters.where === 'here' ? currentFolder : '', opts), filters, Date.now()),
    [records, text, filters, currentFolder, opts],
  );
  const results = useMemo(() => filtered.results.slice(0, 50), [filtered]);
  // an exact phrase found nothing: how many notes have all of its words somewhere
  const allWordsCount = useMemo(
    () => (text.trim() && !opts.eachWord && findTerms(text, true).length > 1 && filtered.results.length === 0 ? applyFilters(searchNotes(records, text, filters.where === 'here' ? currentFolder : '', { ...opts, eachWord: true }), filters, Date.now()).results.length : 0),
    [records, text, filters, currentFolder, opts, filtered],
  );
  const optsOn = optsText(opts);
  useEffect(() => setSel(0), [text, filters]);
  useEffect(() => {
    document.querySelector('.gs-item.sel')?.scrollIntoView?.({ block: 'nearest' });
  }, [sel]);
  const bold = (t: string) => highlightParts(t, words, mo).map((p, i) => (p.hit ? <mark key={i} className="hit-mark">{p.text}</mark> : <React.Fragment key={i}>{p.text}</React.Fragment>));
  return (
    <div className="modal-backdrop gs-backdrop" onClick={onClose}>
      <div className="gs-box" role="dialog" aria-label="Search all notes" onClick={(e) => e.stopPropagation()}>
        <div className="gs-input-row">
          <input
            ref={inputRef}
            className="gs-input"
            type="search"
            placeholder="Search every note: title, ID, bookmarks, picture captions and text…"
            aria-label="Search all notes"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((i) => Math.min(results.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && results[sel]) {
                e.preventDefault();
                rememberSearch(text);
                onOpen(results[sel]!.rec.id, text.trim(), jumpTarget(results[sel]!.hit), opts);
              }
            }}
          />
          <span className="gs-tg-wide">
            <SearchToggles value={opts} onChange={setOpts} testId="gs-toggles" />
          </span>
          <SearchRankInfo />
        </div>
        <FilterChips
          value={filters}
          onChange={setFilters}
          defaults={GLOBAL_FILTERS}
          showWhere
          hereLabel={currentFolder ? `In “${lastOf(currentFolder)}” and below` : 'Top folder and below'}
          uncounted={filtered.uncounted}
          testId="gs-filters"
          lead={
            <span className="gs-tg-narrow">
              <SearchToggles value={opts} onChange={setOpts} testId="gs-toggles-narrow" />
            </span>
          }
        />
        {!text.trim() && recent.length > 0 && (
          <div className="gs-recent" data-testid="gs-recent">
            <div className="gs-recent-head">
              <span>Recent searches</span>
              <button
                type="button"
                onClick={() => {
                  clearRecentSearches();
                  setRecent([]);
                }}
              >
                Clear
              </button>
            </div>
            <div className="gs-recent-list">
              {recent.map((r) => (
                <button key={r} type="button" className="sf-chip" onClick={() => { setText(r); inputRef.current?.focus(); }}>
                  {r}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="gs-status hint">
          {status.phase === 'syncing' ? `Index is updating (${status.done} of ${status.total || '…'})… results may be incomplete. ` : ''}
          {text.trim() ? `${results.length}${results.length === 50 ? '+' : ''} ${results.length === 1 ? 'note' : 'notes'} found${narrows(filters, GLOBAL_FILTERS) ? ' with these filters' : ''}${optsOn ? ` · ${optsOn} on` : ''}` : `Searching everywhere: ${indexedText(status)} indexed`}
        </div>
        <div className="gs-list" role="listbox">
          {text.trim() && results.length === 0 && (
            <div className="empty-list" data-testid="gs-empty">
              {allWordsCount > 0 ? (
                <>
                  No notes with this exact phrase{optsOn ? ` (${optsOn} on)` : ''}.
                  <br />
                  {allWordsCount} {allWordsCount === 1 ? 'note contains' : 'notes contain'} all the words.{' '}
                  <button type="button" className="gs-show-all" onClick={() => setOpts({ ...opts, eachWord: true })}>
                    Show {allWordsCount === 1 ? 'it' : 'them'}
                  </button>
                </>
              ) : (
                `No note matches${optsOn ? ` (${optsOn} on)` : ''}.`
              )}
            </div>
          )}
          {results.map(({ rec, hit }, i) => {
            const path = [rootLabel, ...rec.folder.split('/').filter(Boolean)].join(' / ');
            return (
              // not a <button>: it holds buttons of its own (the bookmarks); the arrow keys and Enter are handled in the search box
              <div
                key={rec.id}
                role="option"
                tabIndex={-1}
                aria-selected={i === sel}
                className={`gs-item ${i === sel ? 'sel' : ''}`}
                onMouseEnter={() => setSel(i)}
                onClick={() => {
                  rememberSearch(text);
                  onOpen(rec.id, text.trim(), jumpTarget(hit), opts);
                }}
              >
                <div className="card-title">
                  {rec.starred && <StarIcon filled />}
                  <span className="card-title-text">{bold(rec.title)}</span>
                  <span className="mono id-chip">{rec.id}</span>
                </div>
                <div className="card-path" title={path}>{path}</div>
                <div className="hit-badges">
                  {hit.kinds.map((k) => (
                    <span key={k} className={`hit-badge hit-${k}`}>{HIT_LABEL[k]}</span>
                  ))}
                </div>
                {hit.bookmarks.slice(0, HIT_BOOKMARKS).map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className="gs-bm"
                    aria-label={`Open at bookmark ${b.label || b.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpen(rec.id, text.trim(), b.id, opts);
                    }}
                  >
                    <BookmarkIcon /> <span className="gs-bm-name">{bold(b.label || b.id)}</span> <span className="mono hit-bm-id">{bold(b.id)}</span>
                  </button>
                ))}
                {hit.bookmarks.length > HIT_BOOKMARKS && <div className="hint gs-bm-more">+{hit.bookmarks.length - HIT_BOOKMARKS} more bookmarks</div>}
                {hit.kinds.includes('caption') && hit.captionExcerpt && <div className="card-snippet hit-line"><span className="hit-tag">Caption</span> {bold(excerptAround(hit.captionExcerpt, words, 150, mo))}</div>}
                {hit.kinds.includes('body') && hit.bodyExcerpt && <div className="card-snippet hit-line">{bold(hit.bodyExcerpt)}</div>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
