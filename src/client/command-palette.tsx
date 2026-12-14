import { useEffect, useMemo, useRef, useState } from 'react';
import { searchNotes, type SearchRecord } from '../shared/search';

/** One action in the palette. Actions that need more input (New note, New folder) open the app's own dialogs. */
export interface PaletteAction {
  id: string;
  label: string;
  /** Extra words that also find this action. */
  keywords?: string;
  /** The shortcut that already does this, shown on the right. */
  shortcut?: string;
  run: () => void;
}

/** Words typed by the person must all appear somewhere in the text. */
const matches = (text: string, query: string) => {
  const hay = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
};

/** Ctrl+K: type to run an action or jump to a note by title or ID. Enter runs the highlighted row, Esc closes. */
export function CommandPalette({
  records,
  rootLabel,
  actions,
  onOpenNote,
  onClose,
}: {
  records: SearchRecord[];
  rootLabel: string;
  actions: PaletteAction[];
  onOpenNote: (id: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => inputRef.current?.focus(), []);

  type Item = { kind: 'action'; key: string; label: string; shortcut?: string; run: () => void } | { kind: 'note'; key: string; id: string; title: string; path: string };
  const items: Item[] = useMemo(() => {
    const q = text.trim();
    const list: Item[] = actions
      .filter((a) => !q || matches(`${a.label} ${a.keywords ?? ''}`, q))
      .map((a) => ({ kind: 'action', key: a.id, label: a.label, shortcut: a.shortcut, run: a.run }));
    if (q) {
      for (const { rec } of searchNotes(records, q).slice(0, 8)) {
        list.push({ kind: 'note', key: `n:${rec.id}`, id: rec.id, title: rec.title || 'Untitled', path: [rootLabel, ...rec.folder.split('/').filter(Boolean)].join(' / ') });
      }
    }
    return list;
  }, [text, actions, records, rootLabel]);

  useEffect(() => setSel(0), [text]);
  useEffect(() => {
    listRef.current?.querySelector('.gs-item.sel')?.scrollIntoView?.({ block: 'nearest' });
  }, [sel]);

  function choose(it: Item | undefined) {
    if (!it) return;
    onClose();
    if (it.kind === 'note') onOpenNote(it.id);
    else window.setTimeout(it.run, 0);
  }

  return (
    <div className="modal-backdrop gs-backdrop" onClick={onClose}>
      <div className="gs-box cp-box" role="dialog" aria-label="Command palette" data-testid="command-palette" onClick={(e) => e.stopPropagation()}>
        <div className="gs-input-row">
          <input
            ref={inputRef}
            className="gs-input"
            type="text"
            placeholder="Type a command or a note title…"
            aria-label="Command palette"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                choose(items[sel]);
              }
            }}
          />
        </div>
        <div className="gs-status hint">Enter runs it · ↑ ↓ to choose · Esc closes</div>
        <div className="gs-list" role="listbox" ref={listRef}>
          {items.length === 0 && <div className="empty-list">Nothing matches.</div>}
          {items.map((it, i) => (
            <div key={it.key} role="option" tabIndex={-1} aria-selected={i === sel} className={`gs-item cp-item ${i === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => choose(it)}>
              {it.kind === 'action' ? (
                <div className="cp-row">
                  <span className="cp-label">{it.label}</span>
                  {it.shortcut && <kbd className="cp-kbd">{it.shortcut}</kbd>}
                </div>
              ) : (
                <div className="cp-row">
                  <span className="cp-label">{it.title}</span>
                  <span className="cp-sub mono">{it.id}</span>
                  <span className="cp-sub cp-path" title={it.path}>{it.path}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
