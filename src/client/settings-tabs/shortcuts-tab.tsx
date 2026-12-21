import { useState } from 'react';
import { comboFromEvent, DEFAULT_SHORTCUTS, formatShortcut, isReservedShortcut, SHORTCUT_IDS, SHORTCUT_LABELS, updateEditedSettings, useEditSettings, type Settings, type ShortcutId } from '../settings';
import { SettingRow, SyncBadge, ScopeIntro } from './common';
import { useEscape } from '../ui-common';

/** Records one key combination. Esc cancels; the key press never reaches the app's own shortcuts. */
function ShortcutRecorder({ id, value, onChange, error }: { id: ShortcutId; value: string; onChange: (combo: string) => void; error: string | null }) {
  const [recording, setRecording] = useState(false);
  return (
    <div className="shortcut-cell">
      <button
        type="button"
        id={`sc-${id}`}
        className={`shortcut-key ${recording ? 'recording' : ''}`}
        aria-label={`Shortcut for ${SHORTCUT_LABELS[id].label}: ${formatShortcut(value)}. Click to change.`}
        onClick={() => setRecording(true)}
        onBlur={() => setRecording(false)}
        onKeyDown={(e) => {
          if (!recording) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') return setRecording(false);
          const combo = comboFromEvent(e.nativeEvent);
          if (combo) {
            setRecording(false);
            onChange(combo);
          }
        }}
      >
        {recording ? 'Press the new keys…' : formatShortcut(value)}
      </button>
      <button type="button" className="bar-btn" disabled={!value} onClick={() => onChange('')} aria-label={`Clear the shortcut for ${SHORTCUT_LABELS[id].label}`}>
        Clear
      </button>
      {error && <div className="field-error" role="alert">{error}</div>}
    </div>
  );
}

export function ShortcutsTab() {
  const s = useEditSettings();
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => updateEditedSettings({ [key]: value } as Partial<Settings>);
  const [errors, setErrors] = useState<Partial<Record<ShortcutId, string>>>({});
  const shortcutsDefault = SHORTCUT_IDS.every((id) => s.shortcuts[id] === DEFAULT_SHORTCUTS[id]);
  const mac = formatShortcut('Mod') === '⌘';

  function assign(id: ShortcutId, combo: string) {
    if (combo) {
      if (isReservedShortcut(combo)) {
        setErrors((e) => ({ ...e, [id]: `${formatShortcut(combo)} is already used by the editor or the browser. Choose another.` }));
        return;
      }
      const other = SHORTCUT_IDS.find((o) => o !== id && s.shortcuts[o] === combo);
      if (other) {
        setErrors((e) => ({ ...e, [id]: `${formatShortcut(combo)} is already used for "${SHORTCUT_LABELS[other].label}".` }));
        return;
      }
    }
    setErrors((e) => ({ ...e, [id]: undefined }));
    set('shortcuts', { ...s.shortcuts, [id]: combo });
  }

  return (
    <div className="settings-tab" data-testid="shortcuts-tab">
      <ScopeIntro>
        Changes apply immediately and are kept on the server, so every device you sign in on looks the same. <SyncBadge />
      </ScopeIntro>

      <div className="section-box">
        <h4>Keyboard shortcuts</h4>
        <p className="hint" style={{ marginTop: 0 }}>
          Click a shortcut, then press the new keys. A shortcut needs {mac ? '⌘' : 'Ctrl'} or Alt (function keys can stand alone). Esc cancels.
        </p>
        {SHORTCUT_IDS.map((id) => (
          <SettingRow keys={['shortcuts']} key={id} id={`sc-${id}`} label={SHORTCUT_LABELS[id].label} hint={SHORTCUT_LABELS[id].hint}>
            <ShortcutRecorder id={id} value={s.shortcuts[id]} error={errors[id] ?? null} onChange={(c) => assign(id, c)} />
          </SettingRow>
        ))}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            disabled={shortcutsDefault}
            onClick={() => {
              setErrors({});
              set('shortcuts', { ...DEFAULT_SHORTCUTS });
            }}
          >
            Reset shortcuts
          </button>
        </div>

        <h4 style={{ marginTop: '1rem' }}>Editor keys (fixed)</h4>
        <p className="hint">Press <kbd>?</kbd> anywhere (outside a text field) to see all of these in one list.</p>
        <ul className="shortcut-fixed">
          {fixedKeyRows().map(([a, b]) => (
            <li key={a}>
              <span>{a}</span>
              <kbd>{b}</kbd>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The keys that cannot be changed (shown in Settings and in the shortcuts sheet). */
function fixedKeyRows(): string[][] {
  return [
    ['Undo / Redo', `${formatShortcut('Mod')}+Z / ${formatShortcut('Mod')}+Y`],
    ['Bold / Italic / Underline', `${formatShortcut('Mod')}+B / I / U`],
    ['Highlight', `${formatShortcut('Mod')}+Shift+H`],
    ['Link to a note', 'type >>>'],
    ['Quick insert menu', 'type /'],
    ['Move around menus', '↑ ↓, Enter to pick, Esc to close'],
    ['Leave Focus mode', 'Esc'],
    ['Show this list', '?'],
  ];
}

/** Press ? to open: every shortcut, read from your Settings so a changed key shows up here too. */
export function ShortcutsSheet({ shortcuts, onClose }: { shortcuts: Record<ShortcutId, string>; onClose: () => void }) {
  useEscape(onClose);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal shortcuts-sheet" role="dialog" aria-label="Keyboard shortcuts" data-testid="shortcuts-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Keyboard shortcuts</h3>
          <button type="button" onClick={onClose}>✕ Close</button>
        </div>
        <ul className="shortcut-fixed">
          {SHORTCUT_IDS.map((id) => (
            <li key={id}>
              <span>{SHORTCUT_LABELS[id].label}</span>
              <kbd>{shortcuts[id] ? formatShortcut(shortcuts[id]) : 'not set'}</kbd>
            </li>
          ))}
        </ul>
        <h4 style={{ margin: '0.9rem 0 0.3rem' }}>Editor keys</h4>
        <ul className="shortcut-fixed">
          {fixedKeyRows().map(([a, b]) => (
            <li key={a}>
              <span>{a}</span>
              <kbd>{b}</kbd>
            </li>
          ))}
        </ul>
        <p className="hint">Change the first list in Settings → Shortcuts.</p>
      </div>
    </div>
  );
}
