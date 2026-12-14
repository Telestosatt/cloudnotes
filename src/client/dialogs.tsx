import React, { useCallback, useEffect, useRef, useState } from 'react';
import { type Settings } from './settings';
import { type PdfDetails } from './print-note';
import { PageNumbersInfo } from './settings-tabs/pdf-tab';
import { ANDROID_PRINT_HINT, useEscape } from './ui-common';
import { FolderRows, RootRow, useFolderTree } from './folder-nav';

/** What one PDF export includes. */
export type PdfChoice = { show: PdfDetails; fileId: boolean; pageNumbers: boolean; androidPrint: boolean };

export const pdfDefaults = (s: Settings): PdfChoice => ({
  show: { id: s.pdfId, path: s.pdfPath, created: s.pdfCreated, updated: s.pdfUpdated, exported: s.pdfExported },
  fileId: s.pdfFileId,
  pageNumbers: s.pdfPageNumbers,
  androidPrint: s.pdfAndroid,
});

/** The window that opens with the PDF button. Changes here apply to this export only; the defaults live in Settings > PDF Export. */
export function PdfExportDialog({ defaults, isDraft, onCancel, onExport }: { defaults: PdfChoice; isDraft: boolean; onCancel: () => void; onExport: (c: PdfChoice) => void }) {
  const [c, setC] = useState<PdfChoice>(defaults);
  const [pnInfo, setPnInfo] = useState(false);
  useEscape(onCancel);
  const det = (k: keyof PdfDetails, label: string, off = false) => (
    <label className="pdf-opt">
      <input type="checkbox" checked={c.show[k]} disabled={off} onChange={(e) => setC((x) => ({ ...x, show: { ...x.show, [k]: e.target.checked } }))} /> {label}
    </label>
  );
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal pdf-dialog" role="dialog" aria-label="Export as PDF" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Export as PDF</h3>
          <button type="button" onClick={onCancel}>✕ Close</button>
        </div>
        <p className="hint">The note title is always printed at the top. These choices apply to this export only; your defaults are in Settings &gt; PDF Export.</p>
        <fieldset className="pdf-group">
          <legend>Details under the title</legend>
          {det('id', 'Note ID', isDraft)}
          {det('path', 'Folder full path')}
          {det('created', 'Created time', isDraft)}
          {det('updated', 'Last updated time', isDraft)}
          {det('exported', 'Export time')}
        </fieldset>
        <fieldset className="pdf-group">
          <legend>File name</legend>
          <label className="pdf-opt">
            <input type="checkbox" checked={c.fileId} disabled={isDraft} onChange={(e) => setC((x) => ({ ...x, fileId: e.target.checked }))} /> Start the file name with the note ID
          </label>
        </fieldset>
        <fieldset className="pdf-group">
          <legend>Pages</legend>
          <div className="pdf-row">
            <label className="pdf-opt">
              <input type="checkbox" checked={c.pageNumbers} onChange={(e) => setC((x) => ({ ...x, pageNumbers: e.target.checked }))} /> Page numbers
            </label>
            <button type="button" className="info-btn" aria-label="More about: Page numbers" aria-expanded={pnInfo} onClick={() => setPnInfo((v) => !v)}>
              ⓘ
            </button>
          </div>
          {pnInfo && <div className="info-box" role="note"><PageNumbersInfo /></div>}
          <label className="pdf-opt">
            <input type="checkbox" checked={c.androidPrint} onChange={(e) => setC((x) => ({ ...x, androidPrint: e.target.checked }))} /> Printing in Android
          </label>
          <div className="hint">{ANDROID_PRINT_HINT}</div>
        </fieldset>
        <p className="hint">In the print window that opens next, choose “Save as PDF”, paper A4, and untick “Headers and footers” so the site address stays out of the file.</p>
        <div className="pdf-actions">
          <button type="button" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn-accent" autoFocus onClick={() => onExport(c)}>Export</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dialogs: name prompt and Folder Tree-Move modal
// ---------------------------------------------------------------------------
export function NameDialog(props: {
  title: string;
  label: string;
  initial: string;
  submitLabel: string;
  hint?: string;
  onSubmit: (value: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(props.initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEscape(props.onClose);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const err = await props.onSubmit(value);
    setBusy(false);
    if (err) setError(err);
  }

  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <form className="modal sm" role="dialog" aria-modal="true" aria-label={props.title} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="modal-header">
          <h3>{props.title}</h3>
          <button type="button" onClick={props.onClose}>
            ✕
          </button>
        </div>
        {error && <div className="banner err">{error}</div>}
        <div className="field">
          <label htmlFor="name-dialog-input">{props.label}</label>
          <input id="name-dialog-input" ref={inputRef} value={value} onChange={(e) => setValue(e.target.value)} maxLength={100} autoComplete="off" required />
          {props.hint && <div className="hint">{props.hint}</div>}
        </div>
        <div className="modal-actions">
          <button type="button" onClick={props.onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !value.trim()}>
            {props.submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

export function MoveDialog(props: {
  title: string;
  subject: string;
  rootLabel: string;
  excludePath: string | null;
  /** The note/folder's current parent (that spot is refused). null = no current spot (creating something new). */
  currentParent: string | null;
  intro?: string;
  targetPrefix?: string;
  submitLabel?: string;
  /** The folder that starts out chosen (default: the top). */
  initial?: string;
  onSubmit: (destination: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const [target, setTarget] = useState(props.initial ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onError = useCallback((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load folders.'), []);
  const ft = useFolderTree(onError);
  useEscape(props.onClose);
  useEffect(() => {
    void ft.load('');
  }, [ft.load]);

  const sameSpot = props.currentParent !== null && target === props.currentParent;
  const targetLabel = target ? `${props.rootLabel} / ${target.split('/').join(' / ')}` : props.rootLabel;

  async function submit() {
    setBusy(true);
    setError(null);
    const err = await props.onSubmit(target);
    setBusy(false);
    if (err) setError(err);
  }

  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <div className="modal sm" role="dialog" aria-modal="true" aria-label={props.title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>{props.title}</h3>
          <button type="button" onClick={props.onClose}>
            ✕
          </button>
        </div>
        <p className="hint">
          {props.intro ?? (
            <>
              Choose a destination for <strong>{props.subject}</strong>.
            </>
          )}
        </p>
        {error && <div className="banner err">{error}</div>}
        <div className="move-tree" role="tree">
          <RootRow label={props.rootLabel} selected={target === ''} onSelect={() => setTarget('')} />
          <div className="tree-children">
            <FolderRows
              parent=""
              tree={ft.tree}
              expanded={ft.expanded}
              selected={target}
              disabledPrefix={props.excludePath}
              onToggle={(p) => void ft.toggle(p)}
              onSelect={setTarget}
            />
          </div>
        </div>
        <p className="move-target">
          {props.targetPrefix ?? 'Move to'}: <strong>{targetLabel}</strong>
          {sameSpot && ' (already here)'}
        </p>
        <div className="modal-actions">
          <button type="button" onClick={props.onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="primary" onClick={submit} disabled={busy || sameSpot}>
            {props.submitLabel ?? 'Move here'}
          </button>
        </div>
      </div>
    </div>
  );
}
