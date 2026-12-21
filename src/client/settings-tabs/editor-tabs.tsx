import { FONT_CHOICES } from '../markdown';
import { AUTOSAVE_CHOICES, DEFAULT_SETTINGS, EDITOR_SIZES, MAX_EDITOR_SIZE, MIN_EDITOR_SIZE, formatShortcut, updateEditedSettings, useEditSettings, type Settings } from '../settings';
import { EDITOR_KEYS, OPENING_KEYS, SettingRow, SyncBadge, TabReset, ScopeIntro } from './common';
import { LeadingCustomInput } from './pdf-tab';
import { ResumeAwaySetting } from './storage-tabs';
import { useEffect, useState } from 'react';

/** Text size: a list of common sizes plus Custom (any whole number from 6 to 96, like a word processor). */
function TextSizeChoice({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const listed = (EDITOR_SIZES as readonly number[]).includes(value);
  const [custom, setCustom] = useState(!listed);
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  useEffect(() => {
    if (!(EDITOR_SIZES as readonly number[]).includes(value)) setCustom(true);
  }, [value]);
  return (
    <div className="mb-choice">
      <select
        id="set-size"
        value={custom ? 'custom' : String(value)}
        onChange={(e) => {
          if (e.target.value === 'custom') setCustom(true);
          else {
            setCustom(false);
            onChange(Number(e.target.value));
          }
        }}
      >
        {EDITOR_SIZES.map((n) => (
          <option key={n} value={n}>
            {n}px{n === DEFAULT_SETTINGS.editorSize ? ' (default)' : ''}
          </option>
        ))}
        <option value="custom">Custom…</option>
      </select>
      {custom && (
        <input
          className="tb-lh-input"
          type="number"
          aria-label="Custom text size in pixels"
          data-testid="size-custom"
          min={MIN_EDITOR_SIZE}
          max={MAX_EDITOR_SIZE}
          step={1}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value !== '' && Number.isInteger(n) && n >= MIN_EDITOR_SIZE && n <= MAX_EDITOR_SIZE) onChange(n);
          }}
          onBlur={() => setDraft(String(value))}
        />
      )}
    </div>
  );
}

/** Settings > Opening Notes: what happens when a note is opened. */
export function OpeningTab() {
  const s = useEditSettings();
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => updateEditedSettings({ [key]: value } as Partial<Settings>);
  return (
    <div className="settings-tab" data-testid="opening-tab">
      <ScopeIntro>
        Changes apply immediately and are kept on the server, so every device you sign in on looks the same. <SyncBadge />
      </ScopeIntro>

      <div className="section-box">
        <h4>Opening &amp; saving notes</h4>
        <SettingRow keys={['openMode']} id="set-open" label="Open saved notes in" hint="Display mode is read-only, so a stray key press cannot change a note. Click Edit to start writing.">
          <select id="set-open" value={s.openMode} onChange={(e) => set('openMode', e.target.value as Settings['openMode'])}>
            <option value="display">Display mode (read-only)</option>
            <option value="edit">Edit mode</option>
          </select>
        </SettingRow>
        <SettingRow keys={['rememberFolds']} id="set-rememberfolds" label="Remember folded headings and closed sections" hint="Reopening a note brings back the headings you folded and the collapsible sections you closed. Kept in this browser only; the note itself is not changed.">
          <input id="set-rememberfolds" type="checkbox" checked={s.rememberFolds} onChange={(e) => set('rememberFolds', e.target.checked)} />
        </SettingRow>
        <SettingRow keys={['readingWidth']} id="set-reading-width" label="Reading width" hint="How wide the text is while you read a note in Display mode. 'Same as Page width' changes nothing.">
          <select id="set-reading-width" value={s.readingWidth} onChange={(e) => set('readingWidth', e.target.value as Settings['readingWidth'])}>
            <option value="same">Same as Page width (default)</option>
            <option value="narrow">Narrow</option>
            <option value="standard">Comfortable</option>
            <option value="wide">Wide</option>
          </select>
        </SettingRow>
        <SettingRow keys={['resumeMode']}
          id="set-resume"
          label="When I open a note I was in before"
          hint="Ask shows a slim bar above the note with a Go there button. Where you were is kept in this browser only; the note itself is not changed."
        >
          <select id="set-resume" value={s.resumeMode} onChange={(e) => set('resumeMode', e.target.value as Settings['resumeMode'])}>
            <option value="ask">Ask me (show the bar)</option>
            <option value="always">Always go there</option>
            <option value="off">Off</option>
          </select>
        </SettingRow>
        {s.resumeMode !== 'off' && <ResumeAwaySetting />}
      </div>
      <TabReset keys={OPENING_KEYS} name="Opening Notes" />
    </div>
  );
}

export function EditorFilesTab() {
  const s = useEditSettings();
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => updateEditedSettings({ [key]: value } as Partial<Settings>);
  return (
    <div className="settings-tab" data-testid="editor-tab">
      <ScopeIntro>
        Changes apply immediately and are kept on the server, so every device you sign in on looks the same. They never change your notes:
        the text is always saved as plain Markdown in <code>note.md</code>. <SyncBadge />
      </ScopeIntro>

      <div className="section-box">
        <h4>Writing</h4>
        <SettingRow keys={['editorFont']} id="set-font" label="Text font" hint="Base font of the note text. Text you format with the toolbar keeps its own font.">
          <select id="set-font" value={s.editorFont} onChange={(e) => set('editorFont', e.target.value as Settings['editorFont'])}>
            {FONT_CHOICES.map((f) => (
              <option key={f.key} value={f.key} className={`fo-${f.key}`}>
                {f.label}
                {f.key === DEFAULT_SETTINGS.editorFont ? ' (default)' : ''}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow keys={['editorSize']} id="set-size" label="Text size">
          <TextSizeChoice value={s.editorSize} onChange={(n) => set('editorSize', n)} />
        </SettingRow>
        <SettingRow keys={['editorLeading', 'editorLeadingCustom']} id="set-leading" label="Line spacing">
          <select id="set-leading" value={s.editorLeading} onChange={(e) => set('editorLeading', e.target.value as Settings['editorLeading'])}>
            <option value="single">Single (1.0)</option>
            <option value="compact">Compact (1.25)</option>
            <option value="normal">Normal (1.5)</option>
            <option value="relaxed">Relaxed (1.8)</option>
            <option value="custom">Custom</option>
          </select>
          {s.editorLeading === 'custom' && <LeadingCustomInput value={s.editorLeadingCustom} onChange={(n) => set('editorLeadingCustom', n)} />}
        </SettingRow>
        <SettingRow keys={['spellcheck']} id="set-spell" label="Spell checking" hint="Uses your browser's spell checker (red underlines).">
          <input id="set-spell" type="checkbox" checked={s.spellcheck} onChange={(e) => set('spellcheck', e.target.checked)} />
        </SettingRow>
        <SettingRow keys={['sectionMaxDepth']}
          id="set-sectiondepth"
          label="Sections inside sections"
          hint="How many levels a collapsible section can be nested inside another. A note that is already deeper still opens fine; this only stops you from building deeper."
        >
          <select id="set-sectiondepth" value={s.sectionMaxDepth} onChange={(e) => set('sectionMaxDepth', Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? 'level' : 'levels'}
                {n === DEFAULT_SETTINGS.sectionMaxDepth ? ' (default)' : ''}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow keys={['toolbarLayout']}
          id="set-toolbar"
          label="Formatting toolbar"
          hint="Multiple lines shows every button, wrapping onto a second or third line when the window is narrow. Single line keeps one row that you scroll sideways."
        >
          <select id="set-toolbar" value={s.toolbarLayout} onChange={(e) => set('toolbarLayout', e.target.value as Settings['toolbarLayout'])}>
            <option value="wrap">Multiple lines (wrap)</option>
            <option value="scroll">Single line (scrollable)</option>
          </select>
        </SettingRow>
        <SettingRow keys={['autosaveSeconds', 'shortcuts']}
          id="set-autosave"
          label="Autosave"
          hint="Saves an already saved note after a pause in typing. A new note is never saved automatically: it waits for your first Save."
        >
          <select
            id="set-autosave"
            value={s.autosaveSeconds}
            onChange={(e) => set('autosaveSeconds', Number(e.target.value) as Settings['autosaveSeconds'])}
          >
            {AUTOSAVE_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n === 0 ? `Off (${formatShortcut(s.shortcuts.save)} only)` : n < 60 ? `After ${n} seconds` : `After ${n / 60} minute${n === 60 ? '' : 's'}`}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow keys={['captionAlign']}
          id="set-captionalign"
          label="Picture captions"
          hint="Where the caption text sits under a picture, measured against the picture's own width. A single caption can have its own choice; this is for every caption that has none."
        >
          <select id="set-captionalign" value={s.captionAlign} onChange={(e) => set('captionAlign', e.target.value as Settings['captionAlign'])}>
            <option value="left">Left</option>
            <option value="center">Center (default)</option>
            <option value="right">Right</option>
          </select>
        </SettingRow>
        <div className="setting-preview" aria-label="Preview">
          The quick brown fox jumps over the lazy dog. <strong>Bold</strong>, <em>italic</em> and <mark>highlighted</mark> text look like this.
        </div>
      </div>
      <TabReset keys={EDITOR_KEYS} name="Editor" />
    </div>
  );
}
