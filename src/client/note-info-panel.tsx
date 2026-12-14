import { useEffect, useRef, useState } from 'react';
import { formatBytes } from '../shared/media';
import { wordsLine } from '../shared/note-info';
import { fmtWhen } from './note-card';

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
export function NoteInfoButton({ info }: { info: () => NoteInfoData }) {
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
      {open && <NoteInfoPanel d={info()} onClose={() => setOpen(false)} />}
    </span>
  );
}

function NoteInfoPanel({ d, onClose }: { d: NoteInfoData; onClose: () => void }) {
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
