import { useCallback, useRef, useState } from 'react';
import { ChevronIcon, FolderIcon, Svg, TrashIcon } from './icons';
import { formatShortcut } from './settings';
import { api, type FolderNode } from './api';
import type { SettingsTabId } from './settings-tabs/modal';
import type { ListView } from './list-utils';

// ---------------------------------------------------------------------------
// Small shared UI helpers
// ---------------------------------------------------------------------------
const NavIcon = ({ kind }: { kind: 'star' | 'clock' | 'eye' | 'all' | 'trash' }) =>
  kind === 'trash' ? (
    <TrashIcon />
  ) : kind === 'star' ? (
    <StarIcon filled={false} className="folder-ico" />
  ) : kind === 'eye' ? (
    <Svg className="folder-ico">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </Svg>
  ) : kind === 'clock' ? (
    <Svg className="folder-ico">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </Svg>
  ) : (
    <Svg className="folder-ico">
      <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
    </Svg>
  );

export function StarIcon({ filled, className = 'star-ico' }: { filled: boolean; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Lazy folder tree state (children are fetched when a folder is expanded)
// ---------------------------------------------------------------------------
export function useFolderTree(onError: (e: unknown) => void) {
  const [tree, setTree] = useState<Record<string, FolderNode[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['']));
  const treeRef = useRef(tree);
  treeRef.current = tree;

  const load = useCallback(
    async (path: string): Promise<boolean> => {
      try {
        const res = await api.listFolders(path);
        setTree((t) => ({ ...t, [path]: res.folders }));
        return true;
      } catch (e) {
        onError(e);
        return false;
      }
    },
    [onError],
  );

  const expand = useCallback(
    async (path: string) => {
      if (!(path in treeRef.current) && !(await load(path))) return;
      setExpanded((s) => new Set(s).add(path));
    },
    [load],
  );

  const toggle = useCallback(
    async (path: string) => {
      if (expanded.has(path)) {
        setExpanded((s) => {
          const n = new Set(s);
          n.delete(path);
          return n;
        });
      } else {
        await expand(path);
      }
    },
    [expanded, expand],
  );

  /** Forget cached children of `prefix` and everything below it. */
  const invalidate = useCallback((prefix: string) => {
    const hit = (k: string) => k === prefix || k.startsWith(prefix + '/');
    setTree((t) => Object.fromEntries(Object.entries(t).filter(([k]) => !hit(k))));
    setExpanded((s) => new Set([...s].filter((k) => !hit(k))));
  }, []);

  const reset = useCallback(() => {
    setTree({});
    setExpanded(new Set(['']));
  }, []);

  /** Expand every ancestor of `path` so it is visible in the tree. */
  const reveal = useCallback(
    async (path: string) => {
      const parts = path.split('/').filter(Boolean);
      let cur = '';
      await expand('');
      for (const part of parts.slice(0, -1)) {
        cur = cur ? `${cur}/${part}` : part;
        await expand(cur);
      }
    },
    [expand],
  );

  return { tree, expanded, load, expand, toggle, invalidate, reset, reveal };
}

interface FolderRowsProps {
  parent: string;
  tree: Record<string, FolderNode[]>;
  expanded: Set<string>;
  selected: string | null;
  disabledPrefix?: string | null;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
}

export function FolderRows(props: FolderRowsProps) {
  const kids = props.tree[props.parent];
  if (!kids) return null;
  return (
    <>
      {kids.map((f) => {
        const loaded = f.path in props.tree;
        const hasKids = !loaded || props.tree[f.path].length > 0;
        const open = props.expanded.has(f.path);
        const disabled =
          !!props.disabledPrefix && (f.path === props.disabledPrefix || f.path.startsWith(props.disabledPrefix + '/'));
        return (
          <div key={f.path}>
            <div className={`tree-row ${props.selected === f.path ? 'selected' : ''}`} data-cn-card={`f:${f.path}`}>
              <button
                type="button"
                className={`chev ${hasKids ? '' : 'spacer'} ${open ? 'open' : ''}`}
                aria-label={`${open ? 'Collapse' : 'Expand'} ${f.name}`}
                aria-expanded={open}
                tabIndex={hasKids ? 0 : -1}
                onClick={() => props.onToggle(f.path)}
              >
                <ChevronIcon />
              </button>
              <button type="button" className="tree-name" disabled={disabled} onClick={() => props.onSelect(f.path)}>
                <FolderIcon />
                <span>{f.name}</span>
              </button>
            </div>
            {open && (
              <div className="tree-children">
                <FolderRows {...props} parent={f.path} />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

export function RootRow({ label, selected, onSelect }: { label: string; selected: boolean; onSelect: () => void }) {
  return (
    <div className={`tree-row ${selected ? 'selected' : ''}`} data-cn-card="f:">
      <span className="chev spacer" />
      <button type="button" className="tree-name" onClick={onSelect}>
        <FolderIcon />
        <span>{label}</span>
      </button>
    </div>
  );
}

/**
 * The folders pane's hamburger flyout: every fixed collection (Folders, Favorites, Recently Opened/Saved, All
 * Notes), Global Search and Settings, plus Trash. Picking a row applies it and closes the menu; it never stays
 * open as a second column. Reachable both from the pane's own header and from the collapsed strip (see the
 * sidebar JSX in Workspace, where the only thing left permanently visible outside "Folders" is this menu).
 */
export function FoldersFlyout({
  view,
  favoriteCount,
  globalSearchShortcut,
  onShowFolders,
  onSelectView,
  onSearchAll,
  onOpenSettings,
  onClose,
}: {
  view: ListView;
  favoriteCount: number;
  globalSearchShortcut: string;
  onShowFolders: () => void;
  onSelectView: (view: Exclude<ListView, 'folder'>) => void;
  onSearchAll: () => void;
  onOpenSettings: (tab?: SettingsTabId) => void;
  onClose: () => void;
}) {
  const pick = (run: () => void) => () => {
    run();
    onClose();
  };
  return (
    <div className="folders-flyout" role="menu" aria-label="Folders menu">
      <button type="button" role="menuitem" className={`flyout-row ${view === 'folder' ? 'selected' : ''}`} onClick={pick(onShowFolders)}>
        <FolderIcon />
        <span>Folders</span>
      </button>
      <button type="button" role="menuitem" className={`flyout-row ${view === 'favorites' ? 'selected' : ''}`} onClick={pick(() => onSelectView('favorites'))}>
        <NavIcon kind="star" />
        <span>Favorites</span>
        {favoriteCount > 0 && <span className="flyout-count">{favoriteCount}</span>}
      </button>
      <button type="button" role="menuitem" className={`flyout-row ${view === 'opened' ? 'selected' : ''}`} onClick={pick(() => onSelectView('opened'))}>
        <NavIcon kind="eye" />
        <span>Recently Opened</span>
      </button>
      <button type="button" role="menuitem" className={`flyout-row ${view === 'saved' ? 'selected' : ''}`} onClick={pick(() => onSelectView('saved'))}>
        <NavIcon kind="clock" />
        <span>Recently Saved</span>
      </button>
      <button type="button" role="menuitem" className={`flyout-row ${view === 'all' ? 'selected' : ''}`} onClick={pick(() => onSelectView('all'))}>
        <NavIcon kind="all" />
        <span>All Notes</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="flyout-row"
        aria-label="Search all notes"
        title={globalSearchShortcut ? `Search all notes (${formatShortcut(globalSearchShortcut)})` : 'Search all notes'}
        onClick={pick(onSearchAll)}
      >
        <span className="flyout-glyph" aria-hidden="true">⌕</span>
        <span>Global Search</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="flyout-row"
        data-testid="flyout-quick-actions"
        title="Quick Actions: jump to a note or run any command"
        onClick={pick(() => window.dispatchEvent(new Event('cn-open-palette')))}
      >
        <span className="flyout-glyph" aria-hidden="true">›_</span>
        <span>Quick Actions</span>
      </button>
      <div className="flyout-gap" role="separator" />
      <button type="button" role="menuitem" className={`flyout-row ${view === 'trash' ? 'selected' : ''}`} onClick={pick(() => onSelectView('trash'))}>
        <NavIcon kind="trash" />
        <span>Trash</span>
      </button>
      <button type="button" role="menuitem" className="flyout-row" onClick={pick(onOpenSettings)}>
        <span className="flyout-glyph" aria-hidden="true">⚙</span>
        <span>Settings</span>
      </button>
    </div>
  );
}
