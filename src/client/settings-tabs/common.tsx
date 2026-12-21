import React, { useEffect, useState } from 'react';
import { getMediaLimits } from '../media';
import { MAX_MB, MIN_MB } from '../../shared/media';
import { DEFAULT_SETTINGS, clearDeviceKeys, setEditScope, updateEditedSettings, useEditScope, useEditSettings, useOverrides, useSyncState, type Settings, type SyncState } from '../settings';
import { VOICE_TYPE_MAX_MINUTES, VOICE_TYPE_MIN_MINUTES, VOICE_TYPE_PRESETS } from '../../shared/transcribe';

/** "Reset this tab to defaults": only the settings of the tab it sits in (Cloud Storage and Security are never part of it). */
export function TabReset({ keys, name }: { keys: (keyof Settings)[]; name: string }) {
  const s = useEditSettings();
  const scope = useEditScope();
  const own = useOverrides();
  if (scope === 'device') {
    const mine = keys.filter((k) => k in own);
    return (
      <div className="settings-reset-row" data-testid="tab-reset">
        <span className="hint">Puts this device's own {name} values back to the shared ones.</span>
        <button type="button" disabled={mine.length === 0} onClick={() => clearDeviceKeys(keys)}>
          Use the shared {name} settings here
        </button>
      </div>
    );
  }
  const isDefault = keys.every((k) => JSON.stringify(s[k]) === JSON.stringify(DEFAULT_SETTINGS[k]));
  return (
    <div className="settings-reset-row" data-testid="tab-reset">
      <span className="hint">Puts only the settings on this tab back to their defaults.</span>
      <button
        type="button"
        disabled={isDefault}
        onClick={() => {
          if (window.confirm(`Reset the ${name} settings to their defaults?\n\nOnly the settings on this tab change.`)) updateEditedSettings(Object.fromEntries(keys.map((k) => [k, DEFAULT_SETTINGS[k]])) as Partial<Settings>);
        }}
      >
        Reset {name} to defaults
      </button>
    </div>
  );
}

/** The two buttons: a change is saved for all devices (on the server) or for this device only (in this browser). */
export function ScopeSwitch() {
  const scope = useEditScope();
  return (
    <div className="scope-row">
      <span className="scope-label" id="scope-label">Changes apply to</span>
      <span className="scope-seg" role="group" aria-labelledby="scope-label">
        <button type="button" data-testid="scope-all" className={scope === 'all' ? 'on' : ''} aria-pressed={scope === 'all'} onClick={() => setEditScope('all')}>
          All devices
        </button>
        <button type="button" data-testid="scope-device" className={scope === 'device' ? 'on' : ''} aria-pressed={scope === 'device'} onClick={() => setEditScope('device')}>
          This device only
        </button>
      </span>
    </div>
  );
}

/** The tab's own intro line. (The "Changes apply to" bar is not part of the tab: the Settings window keeps it fixed on screen.) */
export function ScopeIntro({ children }: { children: React.ReactNode }) {
  const scope = useEditScope();
  if (scope === 'device') return null;
  return (
    <p className="hint" style={{ marginTop: 0 }}>
      {children}
    </p>
  );
}

/** The fixed bar under the tab buttons: a change is saved for all devices (on the server) or for this device only (in this browser). */
export function ScopeBar() {
  const scope = useEditScope();
  return (
    <div className="scopebar" data-testid="scopebar">
      <ScopeSwitch />
      <p className="hint">{scope === 'all' ? 'Kept on the server: every device follows.' : 'Saved in this browser only. Your other devices are not touched.'}</p>
    </div>
  );
}

/** A small mark on a row whose value this device keeps for itself. */
function DeviceMark({ keys }: { keys: (keyof Settings)[] }) {
  const scope = useEditScope();
  const own = useOverrides();
  const mine = keys.filter((k) => k in own);
  if (mine.length === 0) return null;
  return (
    <span className="dev-badge" data-testid="device-mark" title={scope === 'all' ? 'This device keeps its own value, so a change for all devices does not show here.' : undefined}>
      <i aria-hidden="true" />
      {scope === 'device' ? (
        <>
          This device only{' '}
          <button type="button" onClick={() => clearDeviceKeys(mine)}>
            Use shared
          </button>
        </>
      ) : (
        'This device keeps its own'
      )}
    </span>
  );
}

export const EDITOR_KEYS: (keyof Settings)[] = ['editorFont', 'editorSize', 'editorLeading', 'editorLeadingCustom', 'spellcheck', 'sectionMaxDepth', 'toolbarLayout', 'autosaveSeconds', 'captionAlign'];

export const OPENING_KEYS: (keyof Settings)[] = ['openMode', 'rememberFolds', 'readingWidth', 'resumeMode', 'resumeAwayMinutes'];

export const LAYOUT_KEYS: (keyof Settings)[] = ['sidebarWidth', 'listWidth', 'editorWidth', 'focusWidth', 'listCollapsed', 'foldersCollapsed', 'noteSort', 'noteSortReverse', 'listDensity', 'showSnippets', 'showNoteIds'];

export const APPEARANCE_KEYS: (keyof Settings)[] = ['showStatusBar', 'backlinksOpen', 'readingProgress', 'readingTimeLeft', 'softText'];

export const TRASH_KEYS: (keyof Settings)[] = ['confirmTrash', 'trashDays'];

export const MEDIA_KEYS: (keyof Settings)[] = ['singleFileMb', 'imageView', 'bigFiles', 'partSizeMb', 'recordQuality', 'recordBackup', 'noteMaxMb'];

export const AI_KEYS: (keyof Settings)[] = ['voiceTypeMinutes', 'aiModel', 'aiMaxWords'];

export const SEARCH_KEYS: (keyof Settings)[] = ['recentDays', 'cacheOpenedDays', 'cacheSavedDays', 'cacheMaxMb', 'cachePictureMb'];

export const PDF_KEYS: (keyof Settings)[] = ['pdfAsk', 'pdfId', 'pdfPath', 'pdfCreated', 'pdfUpdated', 'pdfExported', 'pdfFileId', 'pdfPageNumbers', 'pdfAndroid'];

/** One labelled choice in the Settings tabs. Every change is applied and saved straight away. */
/**
 * A size in MB: a few suggestions, or "Type your own" for any whole number. A number above what the server accepts in one
 * request is kept (a server of your own may accept it) but flagged, because on Cloudflare the app falls back to the server's limit.
 */
export function MbChoice({ id, value, presets, recommended, onChange }: { id: string; value: number; presets: readonly number[]; recommended: number; onChange: (n: number) => void }) {
  const isPreset = presets.includes(value);
  const [custom, setCustom] = useState(!isPreset);
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Number(draft.trim());
    if (Number.isInteger(n) && n >= MIN_MB && n <= MAX_MB) onChange(n);
    else setDraft(String(value));
  };
  const serverMb = Math.floor(getMediaLimits().maxRequestBytes / (1024 * 1024));
  return (
    <div className="mb-choice">
      <select
        id={id}
        value={custom ? 'custom' : String(value)}
        onChange={(e) => {
          if (e.target.value === 'custom') setCustom(true);
          else {
            setCustom(false);
            onChange(Number(e.target.value));
          }
        }}
      >
        {presets.map((n) => (
          <option key={n} value={n}>
            {n} MB{n === recommended ? ' (recommended)' : ''}
          </option>
        ))}
        <option value="custom">Type your own…</option>
      </select>
      {custom && (
        <span className="mb-custom">
          <input
            id={`${id}-custom`}
            type="number"
            inputMode="numeric"
            min={MIN_MB}
            max={MAX_MB}
            step={1}
            value={draft}
            aria-label="Size in MB"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === 'Enter' && commit()}
          />{' '}
          MB
        </span>
      )}
      {custom && value > serverMb && (
        <div className="mb-warn" role="note">
          This server accepts {serverMb} MB per request, so {serverMb} MB is used for now. Your number takes effect on a server that allows it.
        </div>
      )}
    </div>
  );
}

/** The longest voice typing take: a few ready choices, or a number of your own between the limits. */
export function NumberChoice({ id, value, onChange, presets, min, max, def, unit, label }: { id: string; value: number; onChange: (n: number) => void; presets: readonly number[]; min: number; max: number; def: number; unit: string; label: string }) {
  const isPreset = presets.includes(value);
  const [custom, setCustom] = useState(!isPreset);
  const [draft, setDraft] = useState(String(value));
  const [bad, setBad] = useState('');
  useEffect(() => setDraft(String(value)), [value]);
  const nice = (n: number) => n.toLocaleString('en-US');
  const commit = () => {
    const n = Number(draft.trim());
    if (draft.trim() !== '' && Number.isInteger(n) && n >= min && n <= max) {
      setBad('');
      onChange(n);
    } else {
      setBad(`Type a whole number from ${nice(min)} to ${nice(max)}.`);
      setDraft(String(value));
    }
  };
  return (
    <div className="mb-choice">
      <select
        id={id}
        value={custom ? 'custom' : String(value)}
        onChange={(e) => {
          setBad('');
          if (e.target.value === 'custom') setCustom(true);
          else {
            setCustom(false);
            onChange(Number(e.target.value));
          }
        }}
      >
        {presets.map((n) => (
          <option key={n} value={n}>
            {nice(n)} {unit}
            {n === def ? ' (default)' : ''}
          </option>
        ))}
        <option value="custom">Type your own…</option>
      </select>
      {custom && (
        <span className="mb-custom">
          <input
            id={`${id}-custom`}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            step={1}
            value={draft}
            aria-label={label}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === 'Enter' && commit()}
          />{' '}
          {unit}
        </span>
      )}
      {bad && (
        <div className="mb-warn" role="alert">
          {bad}
        </div>
      )}
    </div>
  );
}

export const NOTE_MB_PRESETS = [5, 10, 20] as const;

export const MinutesChoice = ({ id, value, onChange }: { id: string; value: number; onChange: (n: number) => void }) => (
  <NumberChoice id={id} value={value} onChange={onChange} presets={VOICE_TYPE_PRESETS} min={VOICE_TYPE_MIN_MINUTES} max={VOICE_TYPE_MAX_MINUTES} def={5} unit="minutes" label="Minutes" />
);

export function SettingRow({ id, label, hint, info, keys, inline, children }: { id: string; label: string; hint?: string; info?: React.ReactNode; keys?: (keyof Settings)[]; inline?: boolean; children: React.ReactNode }) {
  const [showInfo, setShowInfo] = useState(false);
  return (
    <div className={inline ? 'setting-row setting-row-inline' : 'setting-row'}>
      <div className="setting-text">
        <div className="setting-label-line">
          <label htmlFor={id}>{label}</label>
          {keys && <DeviceMark keys={keys} />}
          {info && (
            <button type="button" className="info-btn" aria-label={`More about: ${label}`} aria-expanded={showInfo} onClick={() => setShowInfo((v) => !v)}>
              ⓘ
            </button>
          )}
        </div>
        {hint && <div className="hint">{hint}</div>}
        {info && showInfo && <div className="info-box" role="note">{info}</div>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

const SYNC_TEXT: Record<SyncState, string> = {
  local: 'Not synced yet.',
  loading: 'Loading from the server…',
  saving: 'Saving…',
  saved: '✓ Saved on the server.',
  error: 'Could not reach the server. The change is kept in this browser and sent with your next change.',
};

export function SyncBadge() {
  const st = useSyncState();
  return (
    <span className={`sync-badge ${st}`} role="status">
      {SYNC_TEXT[st]}
    </span>
  );
}
