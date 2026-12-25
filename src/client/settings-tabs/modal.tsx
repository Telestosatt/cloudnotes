import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import { LogsTab } from './logs-tab';
import { ScopeBar } from './common';

export type SettingsTabId = 'layout' | 'opening' | 'editor' | 'appearance' | 'files' | 'embedded' | 'ai' | 'shortcuts' | 'templates' | 'storage' | 'search' | 'cache' | 'pdf' | 'trash' | 'cloud' | 'security' | 'pwa' | 'logs';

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
  ['logs', 'Logs'],
];

/** The tabs that have the "Changes apply to" bar. The others (Embedded, Templates, Storage, Trash, Cloud Storage, Security, PWA) are always shared, and Logs belongs to this browser alone. */
const SWITCH_TABS: ReadonlySet<SettingsTabId> = new Set<SettingsTabId>(['layout', 'opening', 'editor', 'appearance', 'files', 'ai', 'shortcuts', 'search', 'cache', 'pdf']);
const tabLabel = (id: SettingsTabId) => SETTINGS_TABS.find(([t]) => t === id)?.[1] ?? id;

type Hit = { tab: SettingsTabId; kind: 'row' | 'box'; label: string; hint: string; value: string; index: number };

const itemLabel = (el: HTMLElement, kind: 'row' | 'box') =>
  (kind === 'box' ? el.querySelector('h4')?.textContent : el.querySelector('.setting-label-line label, .setting-label-line > span')?.textContent)?.trim() ?? '';

/** What a control shows right now, as short text for a search result. */
function controlValue(row: HTMLElement): string {
  const c = row.querySelector('.setting-control') ?? row;
  const sel = c.querySelector('select');
  if (sel) return (sel.selectedOptions[0]?.textContent ?? '').replace(/\s*\(default\)/, '').trim();
  const box = c.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (box) return box.checked ? 'On' : 'Off';
  const input = c.querySelector<HTMLInputElement>('input:not([type="checkbox"]):not([type="radio"]):not([type="file"])');
  if (input && input.type !== 'password') return input.value.slice(0, 24);
  return '';
}

/** The settings that are left on screen after the search filter, as a list of results. */
function collectHits(root: HTMLElement): Hit[] {
  const out: Hit[] = [];
  root.querySelectorAll<HTMLElement>('[data-stab]:not([hidden])').forEach((block) => {
    const tab = block.dataset.stab as SettingsTabId;
    const tabEl = block.querySelector('.settings-tab');
    if (!tabEl) return;
    const boxes = Array.from(tabEl.querySelectorAll<HTMLElement>('.section-box'));
    const rows = Array.from(tabEl.querySelectorAll<HTMLElement>('.setting-row'));
    boxes.forEach((box, index) => {
      if (box.hidden || box.querySelector('.setting-row')) return;
      out.push({ tab, kind: 'box', label: itemLabel(box, 'box'), hint: '', value: '', index });
    });
    rows.forEach((row, index) => {
      if (row.hidden || row.closest('[hidden]')) return;
      const label = itemLabel(row, 'row');
      if (!label) return;
      out.push({ tab, kind: 'row', label, hint: (row.querySelector('.setting-text .hint')?.textContent ?? '').trim().slice(0, 90), value: controlValue(row), index });
    });
  });
  return out;
}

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
  const [hits, setHits] = useState<Hit[]>([]);
  const [backTo, setBackTo] = useState('');
  const [jump, setJump] = useState<Hit | null>(null);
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
    ) : id === 'logs' ? (
      <LogsTab />
    ) : (
      <SecurityTab onUnauthorized={onUnauthorized} />
    );
  // While searching, every tab is on screen at once and the ones that do not match are hidden. Tabs that load their
  // content later are filtered again as it arrives.
  useLayoutEffect(() => {
    const root = bodyRef.current;
    if (!searching || !root) return setLeft(null);
    const run = () => {
      setLeft(filterSettingsDom(root, query));
      const next = collectHits(root);
      setHits((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    run();
    const mo = new MutationObserver(run);
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, [searching, query]);

  // After a click on a search result: scroll to that setting and mark it for a moment.
  useEffect(() => {
    if (!jump || searching) return;
    let tries = 0;
    let timer: number | undefined;
    const find = () => {
      const tabEl = document.querySelector('.settings-modal .settings-tab');
      const items = tabEl ? Array.from(tabEl.querySelectorAll<HTMLElement>(jump.kind === 'box' ? '.section-box' : '.setting-row')) : [];
      const target = items.find((el) => itemLabel(el, jump.kind) === jump.label) ?? items[jump.index];
      if (target) {
        target.scrollIntoView({ block: 'center' });
        target.classList.add('flash');
        window.setTimeout(() => target.classList.remove('flash'), 2000);
        setJump(null);
      } else if (++tries < 20) timer = window.setTimeout(find, 50);
      else setJump(null);
    };
    find();
    return () => window.clearTimeout(timer);
  }, [jump, searching, tab]);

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
            onChange={(e) => {
              setQuery(e.target.value);
              setBackTo('');
            }}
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
                setBackTo('');
                setTab(id);
              }}
            >
              {label}
              {id === 'ai' && <AiUsageChip state={aiUsage} />}
            </button>
          ))}
        </div>

        {!searching && (backTo || SWITCH_TABS.has(tab)) && (
          <div className="scope-sticky" data-testid="scope-sticky">
            {backTo && (
              <div className="sr-back">
                <button
                  type="button"
                  data-testid="settings-back"
                  onClick={() => {
                    setQuery(backTo);
                    setBackTo('');
                  }}
                >
                  ← Back to results for “{backTo}”
                </button>
              </div>
            )}
            {SWITCH_TABS.has(tab) && <ScopeBar />}
          </div>
        )}

        {searching ? (
          <div ref={bodyRef} className="settings-results" data-testid="settings-results">
            {left === 0 && <p className="hint" data-testid="settings-none">No setting matches “{query.trim()}”.</p>}
            {hits.map((h, i) => (
              <button
                key={`${h.tab}-${i}`}
                type="button"
                className="sr"
                data-testid="settings-hit"
                onClick={() => {
                  setBackTo(query.trim());
                  setQuery('');
                  setTab(h.tab);
                  setJump(h);
                }}
              >
                <span className="sr-main">
                  <span className="sr-title">{h.label}</span>
                  <span className="sr-path">
                    {tabLabel(h.tab)}
                    {h.hint ? ` › ${h.hint}` : ''}
                  </span>
                </span>
                <span className="sr-side">
                  {h.value && <span className="sr-value">{h.value}</span>}
                  <span className="sr-go" aria-hidden="true">›</span>
                </span>
              </button>
            ))}
            <div className="ss-hidden" aria-hidden="true">
              {SETTINGS_TABS.map(([id]) => (
                <div key={id} data-stab={id} className="ss-block">
                  {renderTab(id)}
                </div>
              ))}
            </div>
          </div>
        ) : (
          renderTab(tab)
        )}
      </div>
    </div>
  );
}
