import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { indexControl } from './index-control';
import { useStorageSource } from './storage-source';
import { indexedText } from './use-search-index';

/** "just now", "3 minutes ago"… */
export function agoText(ms: number): string {
  if (!ms) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} minute${s < 120 ? '' : 's'} ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hour${s < 7200 ? '' : 's'} ago`;
  return `${Math.floor(s / 86400)} day${s < 172800 ? '' : 's'} ago`;
}

function useOnline(): boolean {
  const [on, setOn] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const up = () => setOn(true);
    const down = () => setOn(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return on;
}

/**
 * The "☁ Koofr ✓" chip in the top bar. Click it for what is going on: is the storage reachable, when the notes were
 * last read, whether something is waiting to be saved, how many notes are counted, and Sync now.
 */
export function SyncChip({
  className,
  text,
  title,
  connected,
  storageName,
  storageMessage,
  unsavedLabel,
  onRecheck,
  onOpenSettings,
}: {
  className: string;
  text: string;
  title?: string;
  /** The storage answered the last check. */
  connected: boolean;
  storageName: string;
  storageMessage?: string;
  /** What has unsaved changes ("note", "new note"…), or '' when nothing waits. */
  unsavedLabel: string;
  onRecheck: () => void;
  onOpenSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const online = useOnline();
  const ctl = useSyncExternalStore(indexControl.subscribe, indexControl.get);
  const storage = useStorageSource();
  const st = ctl?.status;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const problem = !online
    ? 'You are offline. Notes you open from this browser’s copy still work; saving waits until the connection is back.'
    : !connected
      ? storageMessage || 'The cloud storage did not answer.'
      : st?.phase === 'error'
        ? 'The last update of the notes list did not finish. Try Sync now.'
        : '';
  const counted = storage ? storage.records.filter((r) => r.textBytes !== undefined && r.mediaBytes !== undefined).length : 0;
  const total = storage?.records.length ?? 0;
  const syncing = st?.phase === 'syncing';

  return (
    <span className="sync-wrap" ref={wrap}>
      <button type="button" className={className} aria-expanded={open} aria-haspopup="dialog" data-testid="sync-chip" title={title} onClick={() => setOpen((o) => !o)}>
        {text}
      </button>
      {open && (
        <div className={`sync-pop ${problem ? 'bad' : ''}`} role="dialog" aria-label="Sync status" data-testid="sync-pop">
          <div className="toc-head">
            <strong>Sync status</strong>
            <button type="button" className="bar-btn" aria-label="Close sync status" onClick={() => setOpen(false)}>
              ✕
            </button>
          </div>
          {problem && (
            <div className="banner err sync-problem" role="alert" data-testid="sync-problem">
              {problem}
            </div>
          )}
          <div className="fc-row">
            <span className="fc-k">Cloud storage</span>
            <span className="fc-v">{storageName}{online && connected ? ' · connected' : online ? ' · not reachable' : ' · offline'}</span>
          </div>
          <div className="fc-row">
            <span className="fc-k">Notes list</span>
            <span className="fc-v">{!st ? 'not loaded yet' : syncing ? `updating (${st.done} of ${st.total || '…'})` : st.phase === 'error' ? 'update failed' : `read ${agoText(st.syncedAt)}`}</span>
          </div>
          <div className="fc-row">
            <span className="fc-k">Waiting to save</span>
            <span className="fc-v" data-testid="sync-waiting">{unsavedLabel ? `${unsavedLabel} has unsaved changes` : 'nothing'}</span>
          </div>
          <div className="fc-row">
            <span className="fc-k">Notes counted</span>
            <span className="fc-v">{storage ? `${counted} of ${total}` : 'not loaded yet'}</span>
          </div>
          {st && (
            <div className="hint sync-index">Search index: {indexedText(st)}.</div>
          )}
          <div className="sync-actions">
            <button type="button" className="btn-accent" data-testid="sync-now" disabled={!ctl || syncing || !online} onClick={() => { onRecheck(); ctl?.update(); }}>
              {syncing ? 'Syncing…' : problem ? 'Try again' : 'Sync now'}
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
            >
              Cloud Storage settings
            </button>
          </div>
        </div>
      )}
    </span>
  );
}
