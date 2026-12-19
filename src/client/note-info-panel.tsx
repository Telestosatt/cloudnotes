import { useEffect, useRef, useState } from 'react';
import { formatBytes } from '../shared/media';
import { wordsLine } from '../shared/note-info';
import { fmtWhen } from './note-card';

/** What a "Check for changes" found. */
/** The answer of a check. `pictures:N`: the note itself is the same, but N saved pictures were replaced outside the app and were loaded again. */
export type CloudResult = 'same' | 'updated' | 'kept' | 'offline' | 'error' | 'busy' | `pictures:${number}`;
export const picturesUpdated = (r: CloudResult): number => (typeof r === 'string' && r.startsWith('pictures:') ? Number(r.slice('pictures:'.length)) : 0);
export const picturesText = (n: number): string => (n === 1 ? 'Picture updated' : `${n} pictures updated`);

/** The "Cloud copy" row: when this device last compared the note with the cloud, and the button that does it now. */
export interface CloudCheck {
  /** Milliseconds since 1970 of the last comparison in this session; missing = not checked yet. */
  checkedAt?: number;
  check: () => Promise<CloudResult>;
  /** Why a check is not possible right now: a Save is running, or the note is in Edit mode (its text could be half typed). */
  blocked?: 'saving' | 'editing';
}

/** "just now", "12 min ago", "3 h ago", "2 days ago". */
export function agoText(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}

export interface NoteInfoData {
  id: string;
  title: string;
  /** "CloudNotes / SAP / Daily Learnings" */
  path: string;
  created: string;
  updated: string;
  /** Text plus files as of the last save; missing = not counted yet. */
  size?: number;
  mediaBytes?: number;
  words: number;
  /** Notes this one links to / notes that link to it. */
  linksOut: number;
  linksIn: number;
  folds: number;
}

/** The ⓘ next to a note's size: the same facts as the hover card, plus the ID with a Copy button, links and folds. */
export function NoteInfoButton({ info, cloud }: { info: () => NoteInfoData; cloud?: CloudCheck }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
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
  return (
    <span className="note-info-wrap" ref={wrap}>
      <button type="button" className="info-btn" data-testid="note-info-btn" aria-label="Note info" aria-expanded={open} title="Note info" onClick={() => setOpen((o) => !o)}>
        ⓘ
      </button>
      {open && <NoteInfoPanel d={info()} cloud={cloud} onClose={() => setOpen(false)} />}
    </span>
  );
}

function NoteInfoPanel({ d, cloud, onClose }: { d: NoteInfoData; cloud?: CloudCheck; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(d.id).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };
  const text = d.size !== undefined && d.mediaBytes !== undefined ? d.size - d.mediaBytes : undefined;
  const pctText = d.size && text !== undefined ? Math.max(2, Math.round((text / d.size) * 100)) : 0;
  return (
    <div className="note-info-pop" role="dialog" aria-label="Note info" data-testid="note-info">
      <div className="toc-head">
        <strong>Note info</strong>
        <button type="button" className="bar-btn" aria-label="Close note info" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="ni-title">{d.title || 'Untitled'}</div>
      <div className="fc-path">{d.path}</div>
      <hr className="fc-hr" />
      <div className="fc-row">
        <span className="fc-k">ID</span>
        <span className="fc-v">
          <span className="mono id-chip">{d.id}</span>{' '}
          <button type="button" className="bar-btn ni-copy" onClick={copy}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </span>
      </div>
      <div className="fc-row">
        <span className="fc-k">Length</span>
        <span className="fc-v">{wordsLine(d.words)}</span>
      </div>
      <div className="fc-row">
        <span className="fc-k">Size</span>
        <span className="fc-v">{d.size !== undefined ? formatBytes(d.size) : 'not counted yet'}</span>
      </div>
      {d.size !== undefined && d.size > 0 && text !== undefined && (
        <>
          <div className="fc-bar">
            <i className="fc-bar-text" style={{ width: `${pctText}%` }} />
            <i className="fc-bar-files" style={{ width: `${100 - pctText}%` }} />
          </div>
          <div className="fc-row">
            <span className="fc-k">Text</span>
            <span className="fc-v">{formatBytes(text)}</span>
          </div>
          <div className="fc-row">
            <span className="fc-k">Files</span>
            <span className="fc-v">{formatBytes(d.mediaBytes ?? 0)}</span>
          </div>
        </>
      )}
      <hr className="fc-hr" />
      <div className="fc-row">
        <span className="fc-k">Created</span>
        <span className="fc-v">{fmtWhen(d.created)}</span>
      </div>
      <div className="fc-row">
        <span className="fc-k">Last saved</span>
        <span className="fc-v">{fmtWhen(d.updated)}</span>
      </div>
      {cloud && <CloudCopyRow cloud={cloud} />}
      <div className="fc-row">
        <span className="fc-k">Links to other notes</span>
        <span className="fc-v">{d.linksOut}</span>
      </div>
      <div className="fc-row">
        <span className="fc-k">Linked from</span>
        <span className="fc-v">{d.linksIn}</span>
      </div>
      {d.folds > 0 && (
        <div className="fc-row">
          <span className="fc-k">Folded sections</span>
          <span className="fc-v">{d.folds}</span>
        </div>
      )}
    </div>
  );
}

/** How the result of a check reads in the row. "kept" is the only one that needs a second line. */
const RESULT_TEXT: Record<Exclude<CloudResult, 'kept' | `pictures:${number}`>, { text: string; tone: 'ok' | 'err' }> = {
  updated: { text: 'Updated just now', tone: 'ok' },
  same: { text: 'Up to date · just now', tone: 'ok' },
  offline: { text: 'You are offline', tone: 'err' },
  error: { text: 'Cloud not reachable', tone: 'err' },
  busy: { text: 'Not possible right now', tone: 'err' },
};

function CloudCopyRow({ cloud }: { cloud: CloudCheck }) {
  const [phase, setPhase] = useState<'idle' | 'checking' | CloudResult>('idle');
  const [, tick] = useState(0);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    const t = window.setInterval(() => tick((n) => n + 1), 30_000); // "12 min ago" keeps counting while the panel is open
    return () => {
      gone.current = true;
      window.clearInterval(t);
    };
  }, []);
  // A result fades back to "Checked …" after a few seconds; the kept-text warning stays until the next check.
  useEffect(() => {
    if (phase === 'idle' || phase === 'checking' || phase === 'kept') return;
    const t = window.setTimeout(() => setPhase('idle'), 4000);
    return () => window.clearTimeout(t);
  }, [phase]);
  const run = async () => {
    if (phase === 'checking' || cloud.blocked) return;
    setPhase('checking');
    const r = await cloud.check();
    if (!gone.current) setPhase(r);
  };
  const pics = phase !== 'idle' && phase !== 'checking' ? picturesUpdated(phase) : 0;
  const res: { text: string; tone: 'ok' | 'err' } | undefined = pics > 0 ? { text: picturesText(pics), tone: 'ok' } : phase !== 'idle' && phase !== 'checking' && phase !== 'kept' ? RESULT_TEXT[phase as keyof typeof RESULT_TEXT] : undefined;
  const blockText = cloud.blocked === 'saving' ? 'Saving…' : cloud.blocked === 'editing' ? 'Display mode only' : '';
  const text = blockText ? blockText : phase === 'checking' ? 'Checking…' : res ? res.text : cloud.checkedAt === undefined ? 'Not checked yet' : `Checked ${agoText(cloud.checkedAt)}`;
  return (
    <>
      <div className="fc-row ni-cloud" data-testid="note-info-cloud">
        <span className="fc-k">Cloud copy</span>
        <span className="fc-v">
          <span className={`ni-cloud-text${res ? ` ${res.tone}` : ''}`} data-testid="note-info-cloud-text" aria-live="polite">
            {text}
          </span>{' '}
          <button type="button" className="bar-btn ni-copy ni-check" data-testid="note-info-check" disabled={phase === 'checking' || !!cloud.blocked} onClick={() => void run()}>
            {phase === 'checking' ? <i className="ni-spin" aria-hidden="true" /> : <RefreshIcon />}
            Check
          </button>
        </span>
      </div>
      {phase === 'kept' && (
        <div className="ni-cloud-note" data-testid="note-info-cloud-kept">
          A newer version exists. Your text was kept: copy it, then use Reload note.
        </div>
      )}
    </>
  );
}

function RefreshIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 12a8 8 0 1 1-2.3-5.6" />
      <path d="M20 4v5h-5" />
    </svg>
  );
}
