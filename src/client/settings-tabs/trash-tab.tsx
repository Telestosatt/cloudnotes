import { useEffect, useState } from 'react';
import { DEFAULT_SETTINGS, updateSettings, useSettings, type Settings } from '../settings';
import { SettingRow, SyncBadge, TRASH_KEYS, TabReset } from './common';

/** Settings > Trash. */
export function TrashTab() {
  const s = useSettings();
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => updateSettings({ [key]: value } as Partial<Settings>);
  return (
    <div className="settings-tab" data-testid="trash-tab">
      <p className="hint" style={{ marginTop: 0 }}>
        Changes apply immediately and are kept on the server, so every device you sign in on looks the same. <SyncBadge />
      </p>

      <div className="section-box">
        <h4>General</h4>
        <SettingRow id="set-trash" label="Ask before moving a note to the Trash" hint="Trashed notes can always be restored from the Trash.">
          <input id="set-trash" type="checkbox" checked={s.confirmTrash} onChange={(e) => set('confirmTrash', e.target.checked)} />
        </SettingRow>
        <TrashDaysSetting />
      </div>
      <TabReset keys={TRASH_KEYS} name="Trash" />
    </div>
  );
}

const TRASH_DAY_CHOICES = [0, 7, 14, 30, 60, 90, 180, 365] as const;

/** "Empty Trash in … days": ready-made choices, or Custom with a number of days. */
function TrashDaysSetting() {
  const s = useSettings();
  const value = s.trashDays;
  const preset = (TRASH_DAY_CHOICES as readonly number[]).includes(value);
  const [custom, setCustom] = useState(!preset);
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Number(draft.trim());
    if (Number.isInteger(n) && n >= 1 && n <= 3650) updateSettings({ trashDays: n });
    else setDraft(String(value));
  };
  return (
    <SettingRow
      id="set-trash-days"
      label="Empty Trash in"
      hint="Notes and folders that have been in the Trash longer than this are deleted for good. Checked when the app is opened."
    >
      <div className={`mb-choice mb-oneline ${custom ? 'with-custom' : ''}`}>
        <select
          id="set-trash-days"
          value={custom ? 'custom' : String(value)}
          onChange={(e) => {
            if (e.target.value === 'custom') setCustom(true);
            else {
              setCustom(false);
              updateSettings({ trashDays: Number(e.target.value) });
            }
          }}
        >
          {TRASH_DAY_CHOICES.map((n) => (
            <option key={n} value={n}>
              {n === 0 ? 'Never' : `${n} days`}
              {n === DEFAULT_SETTINGS.trashDays ? ' (default)' : ''}
            </option>
          ))}
          <option value="custom">Custom…</option>
        </select>
        {custom && (
          <span className="mb-custom">
            <input
              id="set-trash-days-custom"
              type="number"
              inputMode="numeric"
              min={1}
              max={3650}
              step={1}
              value={draft}
              aria-label="Days in the Trash"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => e.key === 'Enter' && commit()}
            />{' '}
            days
          </span>
        )}
      </div>
    </SettingRow>
  );
}
