import { TRANSCRIBE_LANGS } from '../shared/transcribe';
import { LevelMeter } from './recorder-ui';
import type { VoiceTyping } from './voice-typing';

const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
/** Pressing these buttons must not take the typing focus (and the phone's keyboard) away from the note. */
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

/** The bar under the toolbar while Voice typing is listening, working, or waiting to be tried again. */
export function VoiceTypingBar({ vt }: { vt: VoiceTyping }) {
  const { phase } = vt;
  if (phase === 'idle') return null;
  const left = vt.maxSeconds - vt.seconds;
  const paused = phase === 'paused';
  const listening = phase === 'listening' || paused;
  return (
    <div className={`recbar vt-bar ${phase}`} role="region" aria-label="Voice typing" data-testid="vtbar" data-phase={phase}>
      {phase === 'starting' && (
        <div className="rec-line">
          <span className="vt-spin" aria-hidden="true" />
          <span className="rec-state">Waiting for the microphone…</span>
          <span className="rec-grow" />
          <button type="button" className="rec-btn" onMouseDown={keepFocus} onClick={vt.cancel}>
            Cancel
          </button>
        </div>
      )}
      {listening && (
        <>
          <div className="rec-line rec-top">
            <span className="rec-dot vt-live" aria-hidden="true" />
            <span className="rec-state">{paused ? 'Paused' : 'Listening'}</span>
            <span className="rec-time" aria-label="Time spoken">
              {clock(vt.seconds)}
              <span className="vt-max"> / {clock(vt.maxSeconds)}</span>
            </span>
            <LevelMeter read={vt.readLevel} active={!paused} />
          </div>
          {left <= 15 && !paused && (
            <p className="rec-note vt-warn" role="status">
              Stops and sends by itself in {Math.max(0, left)} s.
            </p>
          )}
          <div className="rec-line rec-bottom">
            <select className="rec-sel" aria-label="Language spoken" title="The language you are speaking (Auto-detect is less sure on short sentences)" value={vt.lang} onChange={(e) => vt.setLang(e.target.value)}>
              {TRANSCRIBE_LANGS.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.code === '' ? '🌐 Auto-detect' : `🌐 ${l.name}`}
                </option>
              ))}
            </select>
            <span className="rec-grow" />
            <span className="rec-actions">
              <button type="button" className="rec-btn" onMouseDown={keepFocus} onClick={vt.cancel}>
                Cancel
              </button>
              <button type="button" className="rec-btn" onMouseDown={keepFocus} onClick={paused ? vt.resume : vt.pause} data-testid="vt-pause">
                {paused ? '● Resume' : '⏸ Pause'}
              </button>
              <button type="button" className="rec-btn primary vt-done" onMouseDown={keepFocus} onClick={vt.stop} data-testid="vt-done">
                ✓ Done
              </button>
            </span>
          </div>
        </>
      )}
      {phase === 'working' && (
        <div className="rec-line">
          <span className="vt-spin" aria-hidden="true" />
          <span className="rec-state" role="status">
            Turning your voice into text…{vt.progress.total > 1 ? ` part ${Math.min(vt.progress.done + 1, vt.progress.total)} of ${vt.progress.total}` : ''}
          </span>
          <span className="rec-grow" />
          <button type="button" className="rec-btn" onMouseDown={keepFocus} onClick={vt.cancel}>
            Cancel
          </button>
        </div>
      )}
      {phase === 'error' && (
        <>
          <div className="rec-line">
            <span className="rec-state vt-err" role="alert">
              Could not turn it into text: {vt.error}
            </span>
          </div>
          <div className="rec-line rec-bottom">
            <span className="rec-note">Your recording is still here. Nothing was lost.</span>
            <span className="rec-grow" />
            <span className="rec-actions">
              <button type="button" className="rec-btn" onMouseDown={keepFocus} onClick={vt.cancel}>
                Discard
              </button>
              <button type="button" className="rec-btn primary vt-done" onMouseDown={keepFocus} onClick={vt.retry}>
                Try again
              </button>
            </span>
          </div>
        </>
      )}
    </div>
  );
}
