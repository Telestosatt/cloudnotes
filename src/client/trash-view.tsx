import { useCallback, useRef, useState } from 'react';
import { api, type NoteFull, type NoteSummary, type TrashFolder, type TrashLevel } from './api';
import { ChevronIcon, FolderIcon, NoteIcon } from './icons';
import { RichEditor } from './rich-editor';

const fmtDate = (iso?: string) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
};
/** A trashed note's `folder` looks like "_Trash/SAP (2026…)/FI"; the API wants the part after "_Trash". */
const relOf = (folder: string) => (folder === '_Trash' ? '' : folder.replace(/^_Trash\//, ''));

export type TrashSelection = { kind: 'folder'; folder: TrashFolder } | { kind: 'note'; path: string; note: NoteSummary };

interface Options {
  fail: (e: unknown, fallback: string) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
  /** Called after something was restored (the folder tree and the note lists need a refresh). */
  onChanged: () => void;
}

/** State and actions of the Trash screen: a lazily loaded tree, the selected item, and Restore / Delete forever / Empty. */
export function useTrash({ fail, notify, onChanged }: Options) {
  const [levels, setLevels] = useState<Record<string, TrashLevel>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<TrashSelection | null>(null);
  const [detail, setDetail] = useState<NoteFull | null>(null);
  const [busy, setBusy] = useState(false);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const detailReq = useRef(0);

  /** Reloads the top level and every open folder (folders that vanished are dropped). */
  const reload = useCallback(async () => {
    const paths = ['', ...expandedRef.current];
    const next: Record<string, TrashLevel> = {};
    const gone: string[] = [];
    try {
      await Promise.all(
        paths.map(async (path) => {
          try {
            next[path] = await api.listTrash(path);
          } catch (e) {
            if (path === '') throw e;
            gone.push(path);
          }
        }),
      );
    } catch (e) {
      fail(e, 'Could not load the trash.');
      return;
    }
    setLevels(next);
    if (gone.length) setExpanded((s) => new Set([...s].filter((p) => !gone.includes(p))));
    setLoaded(true);
  }, [fail]);

  const toggle = useCallback(
    async (path: string) => {
      if (expandedRef.current.has(path)) {
        setExpanded((s) => {
          const n = new Set(s);
          n.delete(path);
          return n;
        });
        return;
      }
      if (!(path in levels)) {
        try {
          const lv = await api.listTrash(path);
          setLevels((l) => ({ ...l, [path]: lv }));
        } catch (e) {
          fail(e, 'Could not open that folder.');
          return;
        }
      }
      setExpanded((s) => new Set(s).add(path));
    },
    [levels, fail],
  );

  const select = useCallback(
    async (sel: TrashSelection | null) => {
      setSelected(sel);
      setDetail(null);
      const req = ++detailReq.current;
      if (sel?.kind !== 'note') return;
      try {
        const r = await api.getTrashedNote(relOf(sel.note.folder), sel.note.id);
        if (req === detailReq.current) setDetail(r.note);
      } catch (e) {
        if (req === detailReq.current) fail(e, 'Could not open that note.');
      }
    },
    [fail],
  );

  const afterChange = useCallback(async () => {
    setSelected(null);
    setDetail(null);
    await reload();
  }, [reload]);

  async function restore() {
    if (!selected || busy) return;
    setBusy(true);
    try {
      if (selected.kind === 'note') {
        const r = await api.restoreTrashedNote(relOf(selected.note.folder), selected.note.id);
        notify('ok', `Restored "${r.note.title}" to ${r.note.folder || 'the top folder'}.`);
      } else {
        const r = await api.restoreTrashedFolder(selected.folder.path);
        notify('ok', `Restored folder "${selected.folder.label}" to ${r.path}${r.merged ? ' (merged into the existing folder)' : ''}.`);
      }
      await afterChange();
      onChanged();
    } catch (e) {
      fail(e, 'Could not restore it.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteForever() {
    if (!selected || busy) return;
    const what = selected.kind === 'note' ? `"${selected.note.title}"` : `the folder "${selected.folder.label}" and everything in it`;
    if (!window.confirm(`Delete ${what} forever?\n\nThis cannot be undone.`)) return;
    setBusy(true);
    try {
      if (selected.kind === 'note') await api.deleteTrashedNote(relOf(selected.note.folder), selected.note.id);
      else await api.deleteTrashedFolder(selected.folder.path);
      notify('ok', 'Deleted forever.');
      await afterChange();
    } catch (e) {
      fail(e, 'Could not delete it.');
    } finally {
      setBusy(false);
    }
  }

  async function empty() {
    if (busy) return;
    if (!window.confirm('Empty the trash?\n\nEvery deleted note and folder (with its media) is removed for good. This cannot be undone.')) return;
    setBusy(true);
    try {
      await api.emptyTrash();
      notify('ok', 'The trash is empty.');
      setExpanded(new Set());
      await afterChange();
    } catch (e) {
      fail(e, 'Could not empty the trash.');
    } finally {
      setBusy(false);
    }
  }

  const root = levels[''];
  const isEmpty = loaded && !!root && root.folders.length === 0 && root.notes.length === 0;
  return { levels, expanded, loaded, selected, detail, busy, isEmpty, reload, toggle, select, restore, deleteForever, empty };
}
export type TrashState = ReturnType<typeof useTrash>;

// ---------------------------------------------------------------------------
// Middle pane: the deleted folders and notes as a tree
// ---------------------------------------------------------------------------
function Level({ t, path }: { t: TrashState; path: string }) {
  const lv = t.levels[path];
  if (!lv) return null;
  return (
    <>
      {lv.folders.map((f) => {
        const open = t.expanded.has(f.path);
        const sel = t.selected?.kind === 'folder' && t.selected.folder.path === f.path;
        return (
          <div key={f.path}>
            <div className={`tree-row trash-row ${sel ? 'selected' : ''}`}>
              <button
                type="button"
                className={`chev ${open ? 'open' : ''}`}
                aria-label={`${open ? 'Collapse' : 'Expand'} ${f.label}`}
                aria-expanded={open}
                onClick={() => void t.toggle(f.path)}
              >
                <ChevronIcon />
              </button>
              <button type="button" className="tree-name" title={f.from ?? f.label} onClick={() => void t.select({ kind: 'folder', folder: f })}>
                <FolderIcon />
                <span>{f.label}</span>
                {fmtDate(f.deleted) && <span className="trash-date">{fmtDate(f.deleted)}</span>}
              </button>
            </div>
            {open && (
              <div className="tree-children">
                <Level t={t} path={f.path} />
              </div>
            )}
          </div>
        );
      })}
      {lv.notes.map((n) => {
        const sel = t.selected?.kind === 'note' && t.selected.note.id === n.id;
        return (
          <div key={n.id} className={`tree-row trash-row ${sel ? 'selected' : ''}`}>
            <span className="chev spacer" />
            <button type="button" className="tree-name" onClick={() => void t.select({ kind: 'note', path: relOf(n.folder), note: n })}>
              <NoteIcon />
              <span>{n.title}</span>
              <span className="mono id-chip">{n.id}</span>
            </button>
          </div>
        );
      })}
    </>
  );
}

export function TrashList({ t }: { t: TrashState }) {
  return (
    <div className="cards trash-tree" role="tree" aria-label="Deleted items">
      {!t.loaded && <div className="empty-list">Loading the trash…</div>}
      {t.isEmpty && <div className="empty-list">The trash is empty.</div>}
      {t.loaded && <Level t={t} path="" />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Right pane: what is selected, with only Restore and Delete forever
// ---------------------------------------------------------------------------
export function TrashDetail(props: {
  t: TrashState;
  resolveTitle: (id: string) => string | null;
  onBack: () => void;
}) {
  const { t } = props;
  const sel = t.selected;
  if (!sel) {
    return (
      <div className="empty-state">
        <h2>Trash</h2>
        <p>Pick a deleted note or folder to see what is inside it. You can then restore it or delete it forever.</p>
      </div>
    );
  }
  const title = sel.kind === 'note' ? sel.note.title : sel.folder.label;
  const origin = sel.kind === 'note' ? null : sel.folder.from;
  return (
    <>
      <div className="editor-bar">
        <div className="group">
          <button type="button" className="bar-btn back-btn" onClick={props.onBack}>
            ← Trash
          </button>
        </div>
        <div className="group">
          <button type="button" className="primary save-btn" disabled={t.busy} onClick={() => void t.restore()}>
            Restore
          </button>
          <button type="button" className="bar-btn danger" disabled={t.busy} onClick={() => void t.deleteForever()}>
            Delete forever
          </button>
        </div>
      </div>
      <div className="lock-banner" role="status">
        {sel.kind === 'note' ? 'This note is in the trash. Restore it to read it in your notes and edit it.' : `This folder is in the trash. Restoring it brings back everything inside${origin ? ` to “${origin}”` : ''}.`}
      </div>
      <div className="editor-scroll">
        <div className="editor-inner">
          <div className="crumbs">
            {sel.kind === 'note' ? (
              <>
                <span className="mono id-chip">{sel.note.id}</span>
                <span>•</span>
                <span>Deleted {fmtDate(sel.note.trashed ?? sel.note.updated)}</span>
              </>
            ) : (
              <span>Deleted {fmtDate(sel.folder.deleted)}</span>
            )}
          </div>
          <h1 className="trash-title">{title}</h1>
          {sel.kind === 'note' && (
            <div className="trash-body">
              {t.detail && t.detail.id === sel.note.id ? (
                <RichEditor
                  key={t.detail.id}
                  initialMarkdown={t.detail.body}
                  editable={false}
                  placeholder=""
                  notes={[]}
                  selfId={t.detail.id}
                  resolveTitle={props.resolveTitle}
                  onOpenNote={() => undefined}
                  onDoc={() => undefined}
                  onState={() => undefined}
                />
              ) : (
                <p className="hint">Loading…</p>
              )}
            </div>
          )}
          {sel.kind === 'folder' && <p className="hint">Open the folder in the list on the left to look at the notes inside it.</p>}
        </div>
      </div>
    </>
  );
}
