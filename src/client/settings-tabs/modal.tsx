import { useLayoutEffect, useRef, useState } from 'react';
import { AiUsageChip, useAiUsage } from '../ai-usage-ui';
import { EditorFilesTab, OpeningTab } from './editor-tabs';
import { TrashTab } from './trash-tab';
import { TemplatesTab } from './templates-tab';
import { AiTab } from './ai-tab';
import { FilesTab } from './files-tab';
import { PdfExportTab } from './pdf-tab';
import { ShortcutsTab } from './shortcuts-tab';
import { IndexCacheTab, SearchTab, StorageTab } from './storage-tabs';
import { AppearanceTab, EmbeddedTab, LayoutTab, PwaTab } from './look-tabs';
import { CloudStorageTab } from './cloud-tab';
import { SecurityTab } from './security-tab';

export type SettingsTabId = 'layout' | 'opening' | 'editor' | 'appearance' | 'files' | 'embedded' | 'ai' | 'shortcuts' | 'templates' | 'storage' | 'search' | 'cache' | 'pdf' | 'trash' | 'cloud' | 'security' | 'pwa';

const SETTINGS_TABS: readonly (readonly [SettingsTabId, string])[] = [
  ['layout', 'Layout'],
  ['opening', 'Opening Notes'],
  ['editor', 'Editor'],
  ['appearance', 'Appearance'],
  ['files', 'Media'],
  ['embedded', 'Embedded'],
  ['ai', 'AI Tools'],
  ['shortcuts', 'Shortcuts'],
  ['templates', 'Templates'],
  ['storage', 'Storage'],
  ['search', 'Search'],
  ['cache', 'Index and Cache'],
  ['pdf', 'PDF Export'],
  ['trash', 'Trash'],
  ['cloud', 'Cloud Storage'],
  ['security', 'Security'],
  ['pwa', 'PWA'],
];

/**
 * Settings search: shows only the settings (rows and boxes) whose words match, from every tab at once. It works on the
 * screen itself, so a setting added to any tab is found without being listed anywhere. Returns how many are left.
 */
function filterSettingsDom(root: HTMLElement, query: string): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (el: Element) => {
    const t = (el.textContent ?? '').toLowerCase();
    return words.every((w) => t.includes(w));
  };
  let total = 0;
  root.querySelectorAll<HTMLElement>('[data-stab]').forEach((block) => {
    const tab = block.querySelector<HTMLElement>('.settings-tab');
    let shown = 0;
    tab?.querySelectorAll<HTMLElement>('.settings-reset-row').forEach((r) => (r.hidden = true));
    if (tab) {
      const boxes = Array.from(tab.querySelectorAll<HTMLElement>('.section-box'));
      // the tab's own intro lines are not settings: they stay out of the results (a tab without boxes or rows is judged as a whole below)
      if (boxes.length || tab.querySelector('.setting-row')) Array.from(tab.children).forEach((c) => { if (!c.matches('.section-box, .setting-row') && !c.querySelector('.section-box, .setting-row')) (c as HTMLElement).hidden = true; });
      for (const box of boxes) {
        const rows = Array.from(box.querySelectorAll<HTMLElement>('.setting-row'));
        const head = box.querySelector('h4');
        if (rows.length === 0) {
          const on = has(box);
          box.hidden = !on;
          if (on) shown++;
          continue;
        }
        const headHit = !!head && has(head);
        let vis = 0;
        for (const r of rows) {
          const on = headHit || has(r);
          r.hidden = !on;
          if (on) vis++;
        }
        box.hidden = vis === 0;
        shown += vis;
      }
      // rows that sit outside any box
      for (const r of Array.from(tab.querySelectorAll<HTMLElement>('.setting-row'))) {
        if (r.closest('.section-box')) continue;
        const on = has(r);
        r.hidden = !on;
        if (on) shown++;
      }
      // a tab made of neither boxes nor rows is matched as a whole
      if (boxes.length === 0 && tab.querySelectorAll('.setting-row').length === 0) {
        const on = has(tab);
        tab.hidden = !on;
        if (on) shown++;
      }
    }
    block.hidden = shown === 0;
    total += shown;
  });
  return total;
}

export function SettingsModal({
  initialTab,
  onClose,
  onUnauthorized,
  hasUnsaved,
  confirmLeave,
}: {
  initialTab?: SettingsTabId;
  onClose: () => void;
  onUnauthorized: () => void;
  hasUnsaved: boolean;
  confirmLeave: (action: string) => boolean;
}) {
  const [tab, setTab] = useState<SettingsTabId>(initialTab ?? 'appearance');
  const [query, setQuery] = useState('');
  const [left, setLeft] = useState<number | null>(null);
  const aiUsage = useAiUsage(tab === 'ai' || query.trim() !== '');
  const bodyRef = useRef<HTMLDivElement>(null);
  const searching = query.trim() !== '';
  const renderTab = (id: SettingsTabId) =>
    id === 'cloud' ? (
      <CloudStorageTab onUnauthorized={onUnauthorized} hasUnsaved={hasUnsaved} confirmLeave={confirmLeave} />
    ) : id === 'layout' ? (
      <LayoutTab />
    ) : id === 'opening' ? (
      <OpeningTab />
    ) : id === 'editor' ? (
      <EditorFilesTab />
    ) : id === 'appearance' ? (
      <AppearanceTab />
    ) : id === 'files' ? (
      <FilesTab />
    ) : id === 'embedded' ? (
      <EmbeddedTab />
    ) : id === 'ai' ? (
      <AiTab usage={aiUsage} />
    ) : id === 'shortcuts' ? (
      <ShortcutsTab />
    ) : id === 'templates' ? (
      <TemplatesTab />
    ) : id === 'storage' ? (
      <StorageTab />
    ) : id === 'search' ? (
      <SearchTab />
    ) : id === 'cache' ? (
      <IndexCacheTab />
    ) : id === 'pdf' ? (
      <PdfExportTab />
    ) : id === 'trash' ? (
      <TrashTab />
    ) : id === 'pwa' ? (
      <PwaTab />
    ) : (
      <SecurityTab onUnauthorized={onUnauthorized} />
    );
  // While searching, every tab is on screen at once and the ones that do not match are hidden. Tabs that load their
  // content later are filtered again as it arrives.
  useLayoutEffect(() => {
    const root = bodyRef.current;
    if (!searching || !root) return setLeft(null);
    const run = () => setLeft(filterSettingsDom(root, query));
    run();
    const mo = new MutationObserver(run);
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, [searching, query]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Settings</h3>
          <input
            className="settings-search"
            type="search"
            data-testid="settings-search"
            placeholder="Search settings…"
            aria-label="Search settings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.preventDefault();
                e.stopPropagation();
                setQuery('');
              }
            }}
          />
          <button type="button" onClick={onClose}>
            ✕ Close
          </button>
        </div>

        <div className="tabs">
          {SETTINGS_TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`tab-btn ${!searching && tab === id ? 'active' : ''}`}
              onClick={() => {
                setQuery('');
                setTab(id);
              }}
            >
              {label}
              {id === 'ai' && <AiUsageChip state={aiUsage} />}
            </button>
          ))}
        </div>

        {searching ? (
          <div ref={bodyRef} className="settings-results" data-testid="settings-results">
            {left === 0 && <p className="hint" data-testid="settings-none">No setting matches “{query.trim()}”.</p>}
            {SETTINGS_TABS.map(([id, label]) => (
              <div key={id} data-stab={id} className="ss-block">
                <button
                  type="button"
                  className="ss-head"
                  onClick={() => {
                    setQuery('');
                    setTab(id);
                  }}
                >
                  {label} <span aria-hidden="true">›</span>
                </button>
                {renderTab(id)}
              </div>
            ))}
          </div>
        ) : (
          renderTab(tab)
        )}
      </div>
    </div>
  );
}
