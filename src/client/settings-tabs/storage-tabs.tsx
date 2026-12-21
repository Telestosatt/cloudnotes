import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { formatBytes } from '../../shared/media';
import { DEFAULT_SETTINGS, RECENT_DAY_CHOICES, RESUME_AWAY_CHOICES, CACHE_MB_MAX, CACHE_PICTURE_MB_MAX, updateEditedSettings, useEditSettings, type Settings } from '../settings';
import { useStorageSource } from '../storage-source';
import { storageOverview } from '../../shared/storage-overview';
import { indexedText } from '../use-search-index';
import { indexControl } from '../index-control';
import { noteCache } from '../note-cache';
import { pictureCache } from '../picture-cache';
import { SEARCH_KEYS, SettingRow, TabReset, ScopeIntro, SyncBadge } from './common';

export function ago(ms: number): string {
  if (!ms) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} minute${s < 120 ? '' : 's'} ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hour${s < 7200 ? '' : 's'} ago`;
  return `${Math.floor(s / 86400)} day${s < 172800 ? '' : 's'} ago`;
}

/** Search index (kept in this browser) and the "recent" window. */
/** Settings > Storage: how much the notes hold, text against files, and where the bytes are. */
export function StorageTab() {
  const src = useStorageSource();
  const ov = useMemo(() => (src ? storageOverview(src.records) : null), [src]);
  if (!src || !ov) {
    return (
      <div className="settings-tab" data-testid="storage-tab">
        <p className="hint">Open your notes first: the numbers come from the notes list.</p>
      </div>
    );
  }
  const ge = ov.uncounted > 0 ? '≥ ' : '';
  const pct = ov.bytes > 0 ? Math.round((ov.textBytes / ov.bytes) * 100) : 0;
  const pathOf = (p: string) => [src.rootLabel, ...p.split('/').filter(Boolean)].join(' / ');
  const rows = (list: typeof ov.folders, folders: boolean) =>
    list.length === 0 ? (
      <p className="hint">Nothing yet.</p>
    ) : (
      <ul className="storage-rows">
        {list.map((r) => (
          <li key={r.key}>
            <span className="st-name" title={folders ? pathOf(r.key) : r.label}>
              {folders ? pathOf(r.key) : r.label}
              <span className="st-sub">{folders ? `${r.notes} ${r.notes === 1 ? 'note' : 'notes'}` : r.key}</span>
            </span>
            <span className="st-bytes mono">{r.atLeast ? '≥ ' : ''}{formatBytes(r.bytes)}</span>
          </li>
        ))}
      </ul>
    );
  return (
    <div className="settings-tab" data-testid="storage-tab">
      <div className="section-box">
        <h4>Storage Usage</h4>
        <div className="storage-total" data-testid="storage-total">
          <span className="st-big mono">{ge}{formatBytes(ov.bytes)}</span>
          <span className="hint">in {ov.notes} {ov.notes === 1 ? 'note' : 'notes'}</span>
        </div>
        <div className="storage-bar" role="img" aria-label={`Text ${pct}%, files ${100 - pct}%`}>
          <span className="st-text" style={{ width: `${pct}%` }} />
        </div>
        <div className="storage-legend">
          <span><i className="sw st-text" /> Text <strong className="mono">{formatBytes(ov.textBytes)}</strong></span>
          <span><i className="sw st-files" /> Files <strong className="mono">{ge}{formatBytes(ov.mediaBytes)}</strong></span>
        </div>
        {ov.uncounted > 0 ? (
          <div className="setting-row">
            <div className="setting-text">
              <div className="hint" data-testid="storage-uncounted">
                {ov.uncounted} of {ov.notes} notes are not counted yet, so their files are missing from the numbers above. Counting reads each note once and keeps the number in the note.
              </div>
            </div>
            <div className="setting-control">
              <button type="button" data-testid="storage-count" disabled={!!src.counting} onClick={() => src.countAll()}>
                {src.counting ? `Counting ${src.counting.done} of ${src.counting.total}…` : `Count ${ov.uncounted} uncounted ${ov.uncounted === 1 ? 'note' : 'notes'}`}
              </button>
            </div>
          </div>
        ) : (
          <p className="hint">Every note is counted.</p>
        )}
      </div>
      <div className="section-box">
        <h4>Biggest folders</h4>
        <p className="hint">Counted by the notes directly in each folder.</p>
        {rows(ov.folders, true)}
      </div>
      <div className="section-box">
        <h4>Biggest notes</h4>
        {rows(ov.biggestNotes, false)}
      </div>
    </div>
  );
}

/** Settings > Search: the defaults of the Case, Whole and Each toggles. */
export function SearchTab() {
  const s = useEditSettings();
  return (
    <div className="settings-tab" data-testid="search-tab">
      <ScopeIntro>Changes apply immediately and are kept on the server. <SyncBadge /></ScopeIntro>
      <div className="section-box" data-testid="search-options-box">
        <h4>Search options</h4>
        <SettingRow keys={['searchOptions']}
          id="set-search-options"
          label="Case, Whole and Each toggles"
          hint="The three buttons next to the search boxes (find in a note, the note list, Global Search). Reset: they are off whenever a search starts. Remember: they stay as you left them in this browser only, and are not synced to your other devices."
        >
          <select id="set-search-options" value={s.searchOptions} onChange={(e) => updateEditedSettings({ searchOptions: e.target.value as Settings['searchOptions'] })}>
            <option value="reset">Reset after each search (default)</option>
            <option value="remember">Remember on this device</option>
          </select>
        </SettingRow>
      </div>
      <TabReset keys={['searchOptions']} name="Search" />
    </div>
  );
}

export function IndexCacheTab() {
  const ctl = useSyncExternalStore(indexControl.subscribe, indexControl.get);
  const st = ctl?.status;
  const [cacheInfo, setCacheInfo] = useState<{ notes: number; images: number; imageBytes: number; bytes: number } | null>(null);
  const refreshCacheInfo = useCallback(() => void noteCache.stats().then(setCacheInfo), []);
  useEffect(refreshCacheInfo, [refreshCacheInfo]);
  const mb = st ? (st.bytes / (1024 * 1024) < 0.1 ? `${Math.max(1, Math.round(st.bytes / 1024))} KB` : `${(st.bytes / (1024 * 1024)).toFixed(1)} MB`) : '';
  return (
    <div className="settings-tab" data-testid="search-cache-tab">
      <ScopeIntro>Changes apply immediately and are kept on the server. <SyncBadge /></ScopeIntro>
      <div className="section-box">
        <h4>Search index</h4>
      <div className="setting-row">
        <div className="setting-text">
          <div className="setting-label-line">
            <span>Index status</span>
          </div>
          <div className="hint" data-testid="index-status">
            {!st
              ? 'Open your notes to see the index.'
              : st.phase === 'syncing'
                ? st.total > 0
                  ? `Updating… ${st.done} of ${st.total} notes read.`
                  : 'Checking your cloud storage for changes…'
                : st.phase === 'error'
                  ? 'The last update did not finish. Try Update now.'
                  : `${indexedText(st)} indexed, updated ${ago(st.syncedAt)}, ${mb}.`}
          </div>
          <div className="hint">Only text (titles, bookmark names, captions and note text) is kept in this browser, never pictures or files. It is erased when you log out.</div>
        </div>
        <div className="setting-control index-actions">
          <button type="button" onClick={() => ctl?.update()} disabled={!ctl || st?.phase === 'syncing'}>
            Update now
          </button>
          <button
            type="button"
            onClick={() => {
              if (window.confirm('Rebuild the search index from scratch?\n\nEvery note is read again from your cloud storage. This can take a while with many notes.')) ctl?.rebuild();
            }}
            disabled={!ctl || st?.phase === 'syncing'}
          >
            Rebuild from scratch
          </button>
        </div>
      </div>
      <DaysSetting
        id="set-recentdays"
        field="recentDays"
        label="Recently opened / saved lists"
        hint="How many days back the Recently opened and Recently saved lists reach. The 10 newest notes always stay in both lists."
      />
      </div>

      <div className="section-box" data-testid="note-cache-box">
        <h4>Saved copies of notes (browser cache)</h4>
        <p className="hint" style={{ marginTop: 0 }}>
          A note you have opened or saved is kept in this browser (its full text with formatting), so it opens at once; the cloud storage is checked in the background.
          A note stays while EITHER time below applies. Erased when you log out.
        </p>
        <DaysSetting id="set-cacheopened" field="cacheOpenedDays" label="Keep notes I opened for" hint="Counted from the last time you opened the note." />
        <DaysSetting id="set-cachesaved" field="cacheSavedDays" label="Keep notes I saved for" hint="Counted from the last time the note was saved." />
        <CacheLimitSetting />
        <PictureLimitSetting />
        <p className="hint">Only pictures you actually looked at are saved, never a whole note's pictures in advance, and never audio, video or other files. Pictures follow their note: they stay as long as the note does.</p>
        <div className="setting-row">
          <div className="setting-text">
            <div className="setting-label-line">
              <span>In this browser now</span>
            </div>
            <div className="hint" data-testid="cache-info">
              {cacheInfo
                ? `${cacheInfo.notes} ${cacheInfo.notes === 1 ? 'note' : 'notes'} and ${cacheInfo.images} ${cacheInfo.images === 1 ? 'picture' : 'pictures'}, ${bytesText(cacheInfo.bytes)} in total (pictures ${bytesText(cacheInfo.imageBytes)}).`
                : '…'}
            </div>
          </div>
          <div className="setting-control index-actions">
            <button
              type="button"
              data-testid="clear-image-cache"
              onClick={() => {
                if (window.confirm('Clear the image cache?\n\nSaved pictures in this browser are erased. Saved note texts stay. Your notes and pictures in the cloud are not touched.')) void noteCache.clearImages().then(() => (pictureCache.forgetMemory(), refreshCacheInfo()));
              }}
            >
              Clear image cache
            </button>
            <button
              type="button"
              data-testid="clear-full-cache"
              onClick={() => {
                if (window.confirm('Clear the full cache?\n\nAll saved copies of notes (and pictures) in this browser are erased. Your notes in the cloud are not touched.')) void noteCache.clear().then(() => (pictureCache.forgetMemory(), refreshCacheInfo()));
              }}
            >
              Clear full cache
            </button>
          </div>
        </div>
      </div>
      <TabReset keys={SEARCH_KEYS} name="Index and Cache" />
    </div>
  );
}

/** Size limit of the browser cache: 300 MB (default) or a number of MB typed by the owner (1 to 999999). */
function CacheLimitSetting() {
  const s = useEditSettings();
  const preset = s.cacheMaxMb === DEFAULT_SETTINGS.cacheMaxMb;
  const [custom, setCustom] = useState(!preset);
  const [draft, setDraft] = useState(String(s.cacheMaxMb));
  useEffect(() => setDraft(String(s.cacheMaxMb)), [s.cacheMaxMb]);
  const commit = () => {
    const n = Number(draft.trim());
    if (Number.isInteger(n) && n >= 1 && n <= CACHE_MB_MAX) updateEditedSettings({ cacheMaxMb: n });
    else setDraft(String(s.cacheMaxMb));
  };
  return (
    <SettingRow keys={['cacheMaxMb']} id="set-cachemax" label="Size limit" hint="Most space the saved notes and pictures may use. When it is full, the oldest notes (with their pictures) are removed first.">
      <div className="mb-choice">
        <select
          id="set-cachemax"
          value={custom ? 'custom' : String(s.cacheMaxMb)}
          onChange={(e) => {
            if (e.target.value === 'custom') setCustom(true);
            else {
              setCustom(false);
              updateEditedSettings({ cacheMaxMb: DEFAULT_SETTINGS.cacheMaxMb });
            }
          }}
        >
          <option value={DEFAULT_SETTINGS.cacheMaxMb}>{DEFAULT_SETTINGS.cacheMaxMb} MB (default)</option>
          <option value="custom">Custom size</option>
        </select>
        {custom && (
          <span className="mb-custom">
            <input id="set-cachemax-custom" type="number" inputMode="numeric" min={1} max={CACHE_MB_MAX} step={1} value={draft} aria-label="Size limit in MB" onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} /> MB
          </span>
        )}
      </div>
    </SettingRow>
  );
}

/** The biggest single picture the cache keeps: 25 MB (default) or a number of MB typed by the owner (1 to 100). */
function PictureLimitSetting() {
  const s = useEditSettings();
  const preset = s.cachePictureMb === DEFAULT_SETTINGS.cachePictureMb;
  const [custom, setCustom] = useState(!preset);
  const effective = Math.min(s.cachePictureMb, Math.floor(s.cacheMaxMb / 2));
  const [draft, setDraft] = useState(String(s.cachePictureMb));
  useEffect(() => setDraft(String(s.cachePictureMb)), [s.cachePictureMb]);
  const commit = () => {
    const n = Number(draft.trim());
    if (Number.isInteger(n) && n >= 1 && n <= CACHE_PICTURE_MB_MAX) updateEditedSettings({ cachePictureMb: n });
    else setDraft(String(s.cachePictureMb));
  };
  return (
    <SettingRow keys={['cacheMaxMb', 'cachePictureMb']}
      id="set-cachepic"
      label="Largest picture to keep"
      hint="A picture bigger than this is shown from the cloud each time and is not saved here."
      info={
        <>
          <p>
            Whatever you choose, the app never saves a picture that is bigger than <b>half of the Size limit</b> above, because one picture should not use up the whole space. This rule is built in and cannot be changed.
          </p>
          <p>
            With your Size limit of {s.cacheMaxMb} MB and this setting, the biggest picture that is really saved is <b>{effective} MB</b>
            {effective < s.cachePictureMb ? ' (the half-limit rule is the smaller one)' : ''}.
          </p>
          <p>Pictures already saved are not removed when you lower this. A change applies to pictures you look at from now on. The choice can be 1 to {CACHE_PICTURE_MB_MAX} MB.</p>
        </>
      }
    >
      <div className="mb-choice">
        <select
          id="set-cachepic"
          value={custom ? 'custom' : String(s.cachePictureMb)}
          onChange={(e) => {
            if (e.target.value === 'custom') setCustom(true);
            else {
              setCustom(false);
              updateEditedSettings({ cachePictureMb: DEFAULT_SETTINGS.cachePictureMb });
            }
          }}
        >
          <option value={DEFAULT_SETTINGS.cachePictureMb}>{DEFAULT_SETTINGS.cachePictureMb} MB (default)</option>
          <option value="custom">Custom size</option>
        </select>
        {custom && (
          <span className="mb-custom">
            <input id="set-cachepic-custom" type="number" inputMode="numeric" min={1} max={CACHE_PICTURE_MB_MAX} step={1} value={draft} aria-label="Largest picture in MB" onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} /> MB
          </span>
        )}
      </div>
    </SettingRow>
  );
}

const bytesText = (n: number) => (n / (1024 * 1024) < 0.1 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);

type DaysField = 'recentDays' | 'cacheOpenedDays' | 'cacheSavedDays';

/** A "number of days" dropdown (1, 3, 7, 14, 30 or Custom) for one setting. */
function DaysSetting({ id, field, label, hint }: { id: string; field: DaysField; label: string; hint: string }) {
  const s = useEditSettings();
  const value = s[field];
  const [custom, setCustom] = useState(!(RECENT_DAY_CHOICES as readonly number[]).includes(value));
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Number(draft.trim());
    if (Number.isInteger(n) && n >= 1 && n <= 365) updateEditedSettings({ [field]: n } as Partial<Settings>);
    else setDraft(String(value));
  };
  return (
    <SettingRow keys={[field]} id={id} label={label} hint={hint}>
      <div className="mb-choice">
        <select
          id={id}
          value={custom ? 'custom' : String(value)}
          onChange={(e) => {
            if (e.target.value === 'custom') setCustom(true);
            else {
              setCustom(false);
              updateEditedSettings({ [field]: Number(e.target.value) } as Partial<Settings>);
            }
          }}
        >
          {RECENT_DAY_CHOICES.map((n) => (
            <option key={n} value={n}>
              {n} {n === 1 ? 'day' : 'days'}
              {n === DEFAULT_SETTINGS[field] ? ' (default)' : ''}
            </option>
          ))}
          <option value="custom">Custom days</option>
        </select>
        {custom && (
          <span className="mb-custom">
            <input id={`${id}-custom`} type="number" inputMode="numeric" min={1} max={365} step={1} value={draft} aria-label="Number of days" onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} /> days
          </span>
        )}
      </div>
    </SettingRow>
  );
}

const AWAY_UNITS = [
  { key: 'minutes', label: 'minutes', mult: 1 },
  { key: 'hours', label: 'hours', mult: 60 },
  { key: 'days', label: 'days', mult: 1440 },
] as const;

const awayLabel = (n: number) => (n < 60 ? `${n} minute${n === 1 ? '' : 's'}` : n < 1440 ? `${n / 60} hour${n === 60 ? '' : 's'}` : `${n / 1440} day${n === 1440 ? '' : 's'}`);

/** "Only offer it if I was away for more than …": ready-made choices, or Custom with a number and minutes / hours / days. */
export function ResumeAwaySetting() {
  const s = useEditSettings();
  const value = s.resumeAwayMinutes;
  const preset = (RESUME_AWAY_CHOICES as readonly number[]).includes(value);
  const [custom, setCustom] = useState(!preset);
  // a custom value is shown in the biggest unit that divides it evenly
  const unitFor = (n: number) => [...AWAY_UNITS].reverse().find((u) => n % u.mult === 0) ?? AWAY_UNITS[0];
  const [unit, setUnit] = useState<(typeof AWAY_UNITS)[number]['key']>(unitFor(value).key);
  const mult = AWAY_UNITS.find((u) => u.key === unit)!.mult;
  const [draft, setDraft] = useState(String(value / mult));
  useEffect(() => {
    const u = unitFor(value);
    setUnit(u.key);
    setDraft(String(value / u.mult));
  }, [value]);
  const commit = (text = draft, m = mult) => {
    const n = Number(text.trim());
    const minutes = n * m;
    if (Number.isFinite(n) && Number.isInteger(minutes) && minutes >= 1 && minutes <= 525600) updateEditedSettings({ resumeAwayMinutes: minutes });
    else setDraft(String(value / mult));
  };
  return (
    <SettingRow keys={['resumeAwayMinutes']} id="set-resume-away" label="Only offer it if I was away for more than" hint="Measured from the last time you read or moved in that note.">
      <div className={`mb-choice mb-oneline ${custom ? "with-custom" : ""}`}>
        <select
          id="set-resume-away"
          value={custom ? 'custom' : String(value)}
          onChange={(e) => {
            if (e.target.value === 'custom') setCustom(true);
            else {
              setCustom(false);
              updateEditedSettings({ resumeAwayMinutes: Number(e.target.value) });
            }
          }}
        >
          {RESUME_AWAY_CHOICES.map((n) => (
            <option key={n} value={n}>
              {awayLabel(n)}
              {n === DEFAULT_SETTINGS.resumeAwayMinutes ? ' (default)' : ''}
            </option>
          ))}
          <option value="custom">Custom</option>
        </select>
        {custom && (
          <span className="mb-custom">
            <input
              id="set-resume-away-custom"
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              value={draft}
              aria-label="Away for at least"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => commit()}
              onKeyDown={(e) => e.key === 'Enter' && commit()}
            />{' '}
            <select
              id="set-resume-away-unit"
              aria-label="Unit"
              value={unit}
              onChange={(e) => {
                const k = e.target.value as typeof unit;
                setUnit(k);
                commit(draft, AWAY_UNITS.find((u) => u.key === k)!.mult);
              }}
            >
              {AWAY_UNITS.map((u) => (
                <option key={u.key} value={u.key}>
                  {u.label}
                </option>
              ))}
            </select>
          </span>
        )}
      </div>
    </SettingRow>
  );
}
