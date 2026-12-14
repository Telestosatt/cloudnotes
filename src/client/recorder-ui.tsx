import { useEffect, useRef, useState } from 'react';
import { MAX_AUDIO_BYTES, formatBytes } from '../shared/media';
import { REC_PRESETS, REC_QUALITIES, durationText, mbPerHour, secondsFor, type RecQuality } from '../shared/recording';
import { defaultVoiceName, type AppliedFilters, type VoiceRecorder } from './recorder';
import { fixUnknownDuration } from './media-speed';
import { recBackup, type RecSession } from './rec-backup';

const clock = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
};

/** The live microphone level: a row of bars that follow the sound (drawn outside React, so it never re-renders the page). */
export function LevelMeter({ read, active }: { read: () => number; active: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  // as many bars as fit the space the meter is given (it stretches across the bar)
  const [count, setCount] = useState(18);
  useEffect(() => {
    const host = ref.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const fit = () => setCount(Math.max(12, Math.min(160, Math.floor((host.clientWidth + 3) / 6))));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(host);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const bars = Array.from(host.children) as HTMLElement[];
    const hist = bars.map(() => 0);
    let raf = 0;
    let last = 0;
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      if (t - last < 60) return;
      last = t;
      hist.shift();
      hist.push(active ? read() : 0);
      bars.forEach((b, i) => b.style.setProperty('height', `${Math.max(8, Math.round(hist[i] * 100))}%`));
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [read, active, count]);
  return (
    <span className="rec-meter" ref={ref} aria-hidden="true" title="Microphone level">
      {Array.from({ length: count }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}

/** The recording to listen to before it goes into the note (a fresh WebM recording has no length yet: it is worked out). */
function ReviewAudio({ src }: { src: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current) fixUnknownDuration(ref.current);
  }, [src]);
  return <audio ref={ref} className="rv-audio" controls preload="metadata" src={src} />;
}

/** "Noise reduction on · echo cancellation off …", from what the browser really applied. */
function filtersText(a: AppliedFilters | null, q: RecQuality): string {
  if (!a) return '';
  const p = REC_PRESETS[q];
  const part = (name: string, want: boolean, got: boolean | null) =>
    got === null ? (want ? `${name}: not available in this browser` : '') : `${name} ${got ? 'on' : 'off'}`;
  return [part('Noise reduction', p.noiseSuppression, a.noiseSuppression), part('echo cancellation', p.echoCancellation, a.echoCancellation), part('volume levelling', p.autoGainControl, a.autoGainControl)]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The recorder under the toolbar: Ready (microphone and quality, level), Recording / Paused (time, level, size and time
 * left, Pause / Resume, Stop, Cancel) and Review (play, name, Add to note / Record again / Discard).
 */
export function RecorderPanel({ voice, editable }: { voice: VoiceRecorder; editable: boolean }) {
  const { phase } = voice;
  const [name, setName] = useState('');
  useEffect(() => {
    if (phase === 'review') setName(defaultVoiceName());
  }, [phase]);
  if (phase === 'idle') return null;

  if (phase === 'review' && voice.review) {
    const r = voice.review;
    const discard = () => {
      if (r.seconds < 5 || window.confirm(`Discard this recording (${clock(r.seconds)})?\n\nIt is not in the note and cannot be brought back.`)) voice.cancel();
    };
    return (
      <div className="recreview" role="region" aria-label="Recording ready" data-testid="rec-review">
        <h4>
          Recording ready{' '}
          <span className="meta">
            {clock(r.seconds)} · {formatBytes(r.blob.size)} · not in the note yet
          </span>
        </h4>
        {voice.autoStopped && <p className="rec-note">It stopped by itself at the size limit for one recording ({formatBytes(MAX_AUDIO_BYTES)}).</p>}
        <ReviewAudio src={r.url} />
        <div className="rv-row">
          <label htmlFor="rec-name">Name</label>
          <input
            id="rec-name"
            type="text"
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && editable) {
                e.preventDefault();
                voice.add(name);
              }
            }}
          />
        </div>
        <div className="rv-actions">
          <button type="button" className="primary" disabled={!editable} title={editable ? 'Put it into the note at the caret (uploaded with the next Save)' : 'Switch to Edit mode to add it'} onClick={() => voice.add(name)}>
            Add to note
          </button>
          <button type="button" onClick={() => (r.seconds < 5 || window.confirm('Record again? This recording is thrown away.') ? voice.again() : undefined)}>
            ● Record again
          </button>
          <span className="grow" />
          <button type="button" className="tb-danger" onClick={discard}>
            Discard
          </button>
        </div>
      </div>
    );
  }

  const ready = phase === 'ready';
  const paused = phase === 'paused';
  const locked = !ready;
  const lockedTitle = 'Change it before you start recording';
  const left = Math.max(0, Math.floor((MAX_AUDIO_BYTES - voice.bytes) / ((REC_PRESETS[voice.quality].kbps * 1000) / 8)));
  const cancel = () => {
    if (ready) return voice.close();
    if (voice.seconds < 5 || window.confirm(`Cancel this recording (${clock(voice.seconds)})?\n\nIt is thrown away.`)) voice.cancel();
  };
  const filters = filtersText(voice.applied, voice.quality);
  return (
    <div className={`recbar ${phase}`} role="region" aria-label="Voice recorder" data-testid="recbar">
      <div className="rec-line rec-top">
        <span className="rec-dot" aria-hidden="true" />
        <span className="rec-state">{ready ? 'Ready' : paused ? 'Paused' : 'Recording'}</span>
        <span className="rec-time" aria-label="Recorded time">
          {clock(voice.seconds)}
        </span>
        <LevelMeter read={voice.readLevel} active={!paused} />
        <span className="rec-size" aria-label="Size">
          {ready ? `up to ${durationText(secondsFor(voice.quality, MAX_AUDIO_BYTES))}` : `${formatBytes(voice.bytes)} · ${durationText(left)} left`}
        </span>
      </div>
      <div className="rec-line rec-bottom">
        <select
          className="rec-sel"
          aria-label="Microphone"
          title={locked ? lockedTitle : 'Microphone'}
          disabled={locked}
          value={voice.deviceId}
          onChange={(e) => voice.setDeviceId(e.target.value)}
        >
          <option value="">🎙 System default</option>
          {voice.devices.map((d) => (
            <option key={d.id} value={d.id}>
              🎙 {d.label}
            </option>
          ))}
          {voice.deviceId && !voice.devices.some((d) => d.id === voice.deviceId) && <option value={voice.deviceId}>🎙 Chosen microphone</option>}
        </select>
        <select
          className="rec-sel"
          aria-label="Quality"
          title={locked ? lockedTitle : REC_PRESETS[voice.quality].hint}
          disabled={locked}
          value={voice.quality}
          onChange={(e) => voice.setQuality(e.target.value as RecQuality)}
        >
          {REC_QUALITIES.map((q) => (
            <option key={q} value={q}>
              {REC_PRESETS[q].label} · ~{mbPerHour(q)} MB/h
            </option>
          ))}
        </select>
        <span className="rec-grow" />
        <span className="rec-actions">
          {ready ? (
            <button type="button" className="rec-btn start" onClick={voice.start}>
              ● Start recording
            </button>
          ) : paused ? (
            <button type="button" className="rec-btn primary" onClick={voice.resume}>
              ● Resume
            </button>
          ) : (
            <button type="button" className="rec-btn" onClick={voice.pause}>
              ⏸ Pause
            </button>
          )}
          {!ready && (
            <button type="button" className="rec-btn stop" onClick={voice.stop}>
              ■ Stop
            </button>
          )}
          <button type="button" className="rec-btn" onClick={cancel}>
            {ready ? '✕ Close' : '✕ Cancel'}
          </button>
        </span>
      </div>
      {filters && <div className="rec-filters">{filters}</div>}
      {!ready && left < 600 && <div className="rec-note">Less than {durationText(left)} left in this recording (one recording holds up to {formatBytes(MAX_AUDIO_BYTES)}).</div>}
    </div>
  );
}

/**
 * A recording left behind by a tab that closed while it was recording (from this browser's copy): Review it (it opens
 * in the recorder's Review, to be added to the open note) or Discard it.
 */
export function RecoveryBanner({ voice }: { voice: VoiceRecorder }) {
  const [left, setLeft] = useState<RecSession[]>([]);
  const [busy, setBusy] = useState(false);
  const check = () => void recBackup.unfinished().then(setLeft);
  useEffect(() => {
    check();
  }, []);
  // back to idle (added or thrown away): look again (there may be another one)
  useEffect(() => {
    if (voice.phase === 'idle') check();
  }, [voice.phase]);
  const s = left[0];
  if (!s || voice.phase !== 'idle') return null;
  const when = new Date(s.started).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="recover" role="alert" data-testid="rec-recover">
      <span aria-hidden="true">⚠</span>
      <span className="recover-text">
        An unfinished recording was found: <b>{clock(s.seconds)}</b> from <b>{when}</b>
        {s.note ? (
          <>
            {' '}
            in <b>{s.note}</b>
          </>
        ) : null}{' '}
        (the tab closed while it was recording).{left.length > 1 ? ` ${left.length - 1} more after this one.` : ''}
      </span>
      <button
        type="button"
        className="primary"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void voice.recover(s.id).then((ok) => {
            setBusy(false);
            if (!ok) check();
          });
        }}
      >
        Review it
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          if (!window.confirm(`Discard this unfinished recording (${clock(s.seconds)})?\n\nIt cannot be brought back.`)) return;
          void recBackup.remove(s.id).then(check);
        }}
      >
        Discard
      </button>
    </div>
  );
}
