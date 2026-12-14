import { useEffect, useMemo, useState } from 'react';
import { type DiffPart, wordDiff } from '../shared/diff';
import { FREE_NEURONS_PER_DAY, REWRITE_LABELS, REWRITE_MODES, type RewriteMode } from '../shared/rewrite';
import type { Rewrite } from './rewrite';

/** Pressing these buttons must not take the typing focus (and the phone's keyboard) away from the note. */
const keepFocus = (e: React.MouseEvent) => e.preventDefault();
type RwView = 'result' | 'changes' | 'original';
const VIEW_LABEL: Record<RwView, string> = { result: 'Result', changes: 'Changes', original: 'Original' };
function Part({ p }: { p: DiffPart }) {
  if (p.kind === 'del') return <del className="rw-del">{p.text}</del>;
  if (p.kind === 'ins') return <ins className="rw-ins">{p.text}</ins>;
  return <>{p.text}</>;
}
const nice = (n: number) => n.toLocaleString('en-US');

const WORKING: Record<RewriteMode, string> = { tidy: 'Tidying up…', summarize: 'Summarizing…', bullets: 'Making bullet points…' };
const REPLACE: Record<Rewrite['what'], string> = { selection: 'Replace selection', note: 'Replace whole note', transcript: 'Replace transcript' };

/** The card under the toolbar: the question, the wait, or the preview with Replace / Insert below / Copy. Nothing is in the note until one of those is chosen. */
export function RewriteBar({ rw, onOpenSettings }: { rw: Rewrite; onOpenSettings: () => void }) {
  const { phase } = rw;
  const [picked, setPicked] = useState<RwView | null>(null);
  const [hidden, setHidden] = useState(false);
  const ready = phase === 'ready';
  // Changes (what the AI altered) only for Tidy up: the other two rewrite everything, so a comparison would be all red and green.
  const diff = useMemo(() => (ready && rw.mode === 'tidy' ? wordDiff(rw.original, rw.result) : null), [ready, rw.mode, rw.original, rw.result]);
  const views: RwView[] = diff ? ['result', 'changes', 'original'] : ['result', 'original'];
  const view: RwView = picked && views.includes(picked) ? picked : diff ? 'changes' : 'result';
  useEffect(() => {
    setPicked(null);
  }, [rw.mode, phase === 'idle']);
  useEffect(() => {
    if (phase === 'idle') setHidden(false);
  }, [phase]);
  if (phase === 'idle') return null;
  const label = REWRITE_LABELS[rw.mode];
  const spot = rw.spot;
  const canReplace = !!spot && spot.same && spot.plain;
  const why = !spot ? '' : !spot.same ? 'The text changed after you pressed the button, so it cannot be replaced.' : !spot.plain ? 'This part has pictures, tables or other blocks, so it can only be added below.' : '';
  const replaceMain = rw.mode === 'tidy';
  return (
    <div className={`recbar rw-bar ${phase}`} role="region" aria-label={`${label}`} data-testid="rwbar" data-phase={phase}>
      {phase === 'confirm' && (
        <>
          <p className="rw-q" role="status">
            <strong>No text is selected.</strong> {label} will use the <strong>whole note</strong>: about {nice(rw.words)} words, roughly {nice(rw.neurons)} of today’s free {nice(FREE_NEURONS_PER_DAY)} AI neurons. Continue?
          </p>
          <div className="rec-line rw-actions">
            <button type="button" className="rec-btn" onMouseDown={keepFocus} onClick={rw.discard} data-testid="rw-cancel">
              Cancel
            </button>
            <button type="button" className="rec-btn primary" onMouseDown={keepFocus} onClick={rw.confirm} data-testid="rw-continue">
              Continue
            </button>
          </div>
        </>
      )}
      {phase === 'toolong' && (
        <>
          <p className="rw-q" role="alert">
            <strong>This text is too long for {label}.</strong> It is about {nice(rw.words)} words and your limit is {nice(rw.maxWords)} words. Select a smaller part, or raise the limit in Settings (AI Tools tab). Nothing was sent.
          </p>
          <div className="rec-line rw-actions">
            <button type="button" className="rec-btn" onMouseDown={keepFocus} onClick={rw.discard} data-testid="rw-cancel">
              Close
            </button>
            <button type="button" className="rec-btn primary" onMouseDown={keepFocus} onClick={() => { rw.discard(); onOpenSettings(); }}>
              Open Settings
            </button>
          </div>
        </>
      )}
      {phase === 'working' && (
        <div className="rec-line">
          <span className="vt-spin" aria-hidden="true" />
          <span className="rec-state" role="status">
            {WORKING[rw.mode]} {rw.words > 1500 ? 'A long text takes a little while.' : ''}
          </span>
          <span className="rec-grow" />
          <button type="button" className="rec-btn" onMouseDown={keepFocus} onClick={rw.discard} data-testid="rw-cancel">
            Cancel
          </button>
        </div>
      )}
      {phase === 'error' && (
        <>
          <p className="rw-q vt-err" role="alert">
            {rw.error}
          </p>
          <div className="rec-line rw-actions">
            <button type="button" className="rec-btn" onMouseDown={keepFocus} onClick={rw.discard} data-testid="rw-cancel">
              Close
            </button>
            <button type="button" className="rec-btn primary" onMouseDown={keepFocus} onClick={rw.retry} data-testid="rw-retry">
              Try again
            </button>
          </div>
        </>
      )}
      {phase === 'ready' && (
        <>
          <div className="rec-line rw-head">
            <span className="rw-pill">Preview: nothing is saved yet</span>
            <span className="rw-seg" role="group" aria-label="Kind of result">
              {REWRITE_MODES.map((m) => (
                <button key={m} type="button" className={m === rw.mode ? 'act' : ''} aria-pressed={m === rw.mode} onMouseDown={keepFocus} onClick={() => rw.switchTo(m)} data-testid={`rw-mode-${m}`}>
                  {REWRITE_LABELS[m]}
                </button>
              ))}
            </span>
            <span className="rec-grow" />
            <button type="button" className="rw-x" aria-label="Discard the preview" title="Discard the preview" onMouseDown={keepFocus} onClick={rw.discard} data-testid="rw-discard">
              ✕
            </button>
          </div>
          <div className="rw-tabs rec-line">
            <span className="rw-seg" role="group" aria-label="What to show">
              {views.map((v) => (
                <button key={v} type="button" className={v === view ? 'act' : ''} aria-pressed={v === view} onMouseDown={keepFocus} onClick={() => setPicked(v)} data-testid={`rw-view-${v}`}>
                  {VIEW_LABEL[v]}
                </button>
              ))}
            </span>
            <span className="rec-grow" />
            <button type="button" className="rw-hide" aria-expanded={!hidden} onMouseDown={keepFocus} onClick={() => setHidden((h) => !h)} data-testid="rw-hide">
              {hidden ? 'Show text' : 'Hide text'}
            </button>
          </div>
          {view === 'changes' && diff && !hidden && (
            <p className="rw-legend" data-testid="rw-legend">
              <del className="rw-del">removed</del> <ins className="rw-ins">added</ins> · {diff.changes === 0 ? 'no changes' : diff.changes === 1 ? '1 change' : `${diff.changes} changes`}
            </p>
          )}
          {!diff && rw.mode === 'tidy' && !hidden && <p className="rec-note">This text is too long to compare word by word, so Changes is not shown. Original has your text.</p>}
          {!hidden && (
            <div className="rw-text" tabIndex={0} aria-label={`${label} ${VIEW_LABEL[view].toLowerCase()}`} data-testid="rw-text" data-view={view}>
              {view === 'result' && rw.result}
              {view === 'original' && rw.original}
              {view === 'changes' && diff && diff.parts.map((p, i) => <Part key={i} p={p} />)}
            </div>
          )}
          {rw.model && !hidden && (
            <p className="rw-model" data-testid="rw-model">
              Written by {rw.model}
            </p>
          )}
          {spot?.formatted && canReplace && <p className="rec-note">Replacing drops bold, links and other formatting in the old text. Insert below keeps it.</p>}
          {!canReplace && why && <p className="rec-note">{why}</p>}
          {rw.error && (
            <p className="rec-note vt-err" role="alert">
              {rw.error}
            </p>
          )}
          <div className="rec-line rw-actions">
            <button type="button" className={`rec-btn${replaceMain ? ' primary' : ''}`} disabled={!canReplace} onMouseDown={keepFocus} onClick={() => rw.putIn('replace')} data-testid="rw-replace">
              {REPLACE[rw.what]}
            </button>
            <button type="button" className={`rec-btn${replaceMain ? '' : ' primary'}`} onMouseDown={keepFocus} onClick={() => rw.putIn('below')} data-testid="rw-below">
              Insert below
            </button>
            <button type="button" className="rec-btn" onMouseDown={keepFocus} onClick={rw.copy} data-testid="rw-copy">
              {rw.copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
