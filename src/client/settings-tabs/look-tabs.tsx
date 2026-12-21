import { useState } from 'react';
import { installApp, isStandalone, useCanInstall } from '../pwa';
import { EmbedSitesSection } from '../embed-settings';
import { updateEditedSettings, useEditSettings, type Settings } from '../settings';
import { APPEARANCE_KEYS, LAYOUT_KEYS, SettingRow, SyncBadge, TabReset, ScopeIntro } from './common';
import { SORT_ORDER_LABELS } from '../ui-common';

export function LayoutTab() {
  const s = useEditSettings();
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => updateEditedSettings({ [key]: value } as Partial<Settings>);

  return (
    <div className="settings-tab" data-testid="layout-tab">
      <ScopeIntro>
        Changes apply immediately and are kept on the server, so every device you sign in on looks the same. <SyncBadge />
      </ScopeIntro>

      <div className="section-box">
        <h4>Pane View</h4>
        <SettingRow keys={['sidebarWidth']} id="set-sidebar" label="Folders pane width">
          <select id="set-sidebar" value={s.sidebarWidth} onChange={(e) => set('sidebarWidth', e.target.value as Settings['sidebarWidth'])}>
            <option value="narrow">Narrow</option>
            <option value="standard">Standard</option>
            <option value="wide">Wide</option>
          </select>
        </SettingRow>
        <SettingRow keys={['listWidth']} id="set-listwidth" label="Note list width">
          <select id="set-listwidth" value={s.listWidth} onChange={(e) => set('listWidth', e.target.value as Settings['listWidth'])}>
            <option value="narrow">Narrow</option>
            <option value="standard">Standard</option>
            <option value="wide">Wide</option>
          </select>
        </SettingRow>
        <SettingRow keys={['editorWidth']} id="set-width" label="Page width" hint="How wide the writing area is. Compact is the original look; Full width uses all the space next to the note list.">
          <select id="set-width" value={s.editorWidth} onChange={(e) => set('editorWidth', e.target.value as Settings['editorWidth'])}>
            <option value="narrow">Compact (original)</option>
            <option value="standard">Comfortable (default)</option>
            <option value="wide">Wide</option>
            <option value="full">Full width</option>
          </select>
        </SettingRow>
        <SettingRow keys={['focusWidth']} id="set-focus-width" label="Focus mode width" hint="How wide the writing area is in Focus mode, when only the note is shown.">
          <select id="set-focus-width" value={s.focusWidth} onChange={(e) => set('focusWidth', e.target.value as Settings['focusWidth'])}>
            <option value="narrow">Compact (original)</option>
            <option value="standard">Comfortable</option>
            <option value="wide">Wide (default)</option>
            <option value="full">Full width</option>
          </select>
        </SettingRow>
        <SettingRow keys={['listCollapsed']} id="set-listcollapsed" label="Hide the note list" hint="Folds the note list into a thin strip for more room to write. You can also use the ‹ button at the top of the list.">
          <input id="set-listcollapsed" type="checkbox" checked={s.listCollapsed} onChange={(e) => set('listCollapsed', e.target.checked)} />
        </SettingRow>
        <SettingRow keys={['foldersCollapsed']} id="set-folderscollapsed" label="Hide the folders pane" hint="Folds the folders pane into a thin strip. You can also use the ☰ button at the top of the pane; click anywhere on the strip to open it again.">
          <input id="set-folderscollapsed" type="checkbox" checked={s.foldersCollapsed} onChange={(e) => set('foldersCollapsed', e.target.checked)} />
        </SettingRow>
      </div>

      <div className="section-box">
        <h4>Note list</h4>
        <SettingRow keys={['noteSort']} id="set-sort" label="Sort notes by" hint="Applies to folders, Favorites and All notes. Recently saved and Recently opened keep their own order. Size is the note's text plus its files; a note whose files were never counted sorts by its text only.">
          <select id="set-sort" value={s.noteSort} onChange={(e) => set('noteSort', e.target.value as Settings['noteSort'])}>
            <option value="title">Title</option>
            <option value="updated">Last updated</option>
            <option value="created">Created</option>
            <option value="size">Size</option>
          </select>
        </SettingRow>
        <SettingRow keys={['noteSortReverse', 'noteSort']} id="set-sortdir" label="Order">
          <select id="set-sortdir" value={s.noteSortReverse ? 'reverse' : 'usual'} onChange={(e) => set('noteSortReverse', e.target.value === 'reverse')}>
            <option value="usual">{SORT_ORDER_LABELS[s.noteSort][0]}</option>
            <option value="reverse">{SORT_ORDER_LABELS[s.noteSort][1]}</option>
          </select>
        </SettingRow>
        <SettingRow keys={['listDensity']} id="set-density" label="Note list density" hint="Compact fits more notes on the screen.">
          <select id="set-density" value={s.listDensity} onChange={(e) => set('listDensity', e.target.value as Settings['listDensity'])}>
            <option value="comfortable">Comfortable</option>
            <option value="compact">Compact</option>
          </select>
        </SettingRow>
        <SettingRow keys={['showSnippets']} id="set-snippets" label="Show a text preview on note cards">
          <input id="set-snippets" type="checkbox" checked={s.showSnippets} onChange={(e) => set('showSnippets', e.target.checked)} />
        </SettingRow>
        <SettingRow keys={['showNoteIds']} id="set-ids" label="Show note IDs on note cards">
          <input id="set-ids" type="checkbox" checked={s.showNoteIds} onChange={(e) => set('showNoteIds', e.target.checked)} />
        </SettingRow>
      </div>
      <TabReset keys={LAYOUT_KEYS} name="Layout" />
    </div>
  );
}

/** Settings > PWA: install CloudNotes as an app. */
export function PwaTab() {
  const canInstall = useCanInstall();
  const [installMsg, setInstallMsg] = useState('');
  return (
    <div className="settings-tab" data-testid="pwa-tab">
      <div className="section-box" data-testid="install-box">
        <h4>Install as an app</h4>
        <SettingRow
          id="set-install"
          label="CloudNotes app"
          hint={
            isStandalone()
              ? 'You are using the installed app.'
              : canInstall
                ? 'Opens in its own window with its own icon, like any other app. Your notes stay in your cloud storage.'
                : 'Your browser has not offered to install it. On a computer or Android, look for “Install app” in the browser menu; on an iPhone or iPad, use Share → Add to Home Screen.'
          }
        >
          {!isStandalone() && (
            <button
              type="button"
              data-testid="install-app"
              disabled={!canInstall}
              onClick={async () => setInstallMsg((await installApp()) === 'accepted' ? 'Installed.' : '')}
            >
              Install app
            </button>
          )}
        </SettingRow>
        {installMsg && <div className="hint" role="status">{installMsg}</div>}
      </div>
      <ThisAppBox />
    </div>
  );
}

/** Settings > PWA > This app: the web address this copy of CloudNotes runs from (production and preview builds differ) and how it is running. */
function ThisAppBox() {
  const [copied, setCopied] = useState(false);
  const address = window.location.origin;
  const copy = () => {
    void navigator.clipboard?.writeText(address).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };
  return (
    <div className="section-box this-app" data-testid="this-app-box">
      <h4>This app</h4>
      <SettingRow id="set-app-address" label="Address" hint="The web address of this app.">
        <button type="button" data-testid="copy-app-address" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </SettingRow>
      <div className="app-address mono" data-testid="app-address">
        {address}
      </div>
      <SettingRow id="set-app-mode" label="Running as">
        <span className="app-mode" data-testid="app-mode">
          {isStandalone() ? 'Installed app' : 'Browser tab'}
        </span>
      </SettingRow>
    </div>
  );
}

export function AppearanceTab() {
  const s = useEditSettings();
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => updateEditedSettings({ [key]: value } as Partial<Settings>);
  return (
    <div className="settings-tab" data-testid="appearance-tab">
      <ScopeIntro>
        Changes apply immediately and are kept on the server, so every device you sign in on looks the same. <SyncBadge />
      </ScopeIntro>

      <div className="section-box">
        <h4>Appearance</h4>
        <SettingRow keys={['showStatusBar']} id="set-statusbar" label="Show the status bar" hint="Word count, selection size and dates at the bottom of a note.">
          <input id="set-statusbar" type="checkbox" checked={s.showStatusBar} onChange={(e) => set('showStatusBar', e.target.checked)} />
        </SettingRow>
        <SettingRow keys={['backlinksOpen']} id="set-backlinks" label="Open the Backlinks panel by default">
          <input id="set-backlinks" type="checkbox" checked={s.backlinksOpen} onChange={(e) => set('backlinksOpen', e.target.checked)} />
        </SettingRow>
        <SettingRow keys={['readingProgress']} id="set-reading-progress" label="Reading progress line" hint="In Display mode on a long note: a thin line along the top of the note that fills as you read.">
          <input id="set-reading-progress" type="checkbox" checked={s.readingProgress} onChange={(e) => set('readingProgress', e.target.checked)} />
        </SettingRow>
        <SettingRow keys={['readingTimeLeft']} id="set-reading-left" label="Reading time left" hint="In Display mode on a long note: the label in the corner, like “11% · 2 min left”.">
          <input id="set-reading-left" type="checkbox" checked={s.readingTimeLeft} onChange={(e) => set('readingTimeLeft', e.target.checked)} />
        </SettingRow>
        <SettingRow keys={['softText']}
          id="set-softtext"
          label="Softer text"
          hint="Note text in the Obsidian and Midnight themes is a little dimmer, which is easier on the eyes in a dark room. Headings stay bright. Off by default."
        >
          <input id="set-softtext" type="checkbox" checked={s.softText} onChange={(e) => updateEditedSettings({ softText: e.target.checked })} />
        </SettingRow>
      </div>
      <TabReset keys={APPEARANCE_KEYS} name="Appearance" />
    </div>
  );
}

/** Settings > Embedded: the sites whose players may appear inside notes. */
export function EmbeddedTab() {
  return (
    <div className="settings-tab" data-testid="embedded-tab">
      <EmbedSitesSection />
    </div>
  );
}
