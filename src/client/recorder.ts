import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_AUDIO_BYTES } from '../shared/media';
import { REC_PRESETS, type RecQuality } from '../shared/recording';
import { recBackup } from './rec-backup';

/** Best audio format this browser can record: Chrome/Edge give WebM, Firefox Ogg, Safari MP4 audio. */
export function pickRecordingFormat(): { mime: string; ext: string } | null {
  const MR = (typeof window !== 'undefined' ? (window as unknown as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder : undefined);
  if (!MR) return null;
  const options: { mime: string; ext: string }[] = [
    { mime: 'audio/webm;codecs=opus', ext: 'weba' },
    { mime: 'audio/ogg;codecs=opus', ext: 'ogg' },
    { mime: 'audio/mp4', ext: 'm4a' },
    { mime: 'audio/webm', ext: 'weba' },
  ];
  for (const o of options) {
    try {
      if (MR.isTypeSupported(o.mime)) return o;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

/** The name of a browser error. Firefox's OverconstrainedError is not a DOMException, so the name is read from any error. */
export function errName(e: unknown): string {
  return e && typeof e === 'object' && typeof (e as { name?: unknown }).name === 'string' ? (e as { name: string }).name : '';
}

/** The chosen microphone is gone, or refuses the filter settings: try the default microphone, then plain audio. */
async function getFallback(base: MediaTrackConstraints): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: base });
  } catch (e) {
    if (errName(e) !== 'OverconstrainedError') throw e;
    return navigator.mediaDevices.getUserMedia({ audio: true });
  }
}

export function micErrorMessage(e: unknown): string {
  const name = errName(e);
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone access is blocked. Allow the microphone for this site (lock icon in the address bar), then try again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found on this device.';
  if (name === 'NotReadableError') return 'The microphone is in use by another app. Close it and try again.';
  // an error this app has no wording for: say what the browser reported, so the real cause can be found
  console.warn('Microphone could not be started:', e);
  const detail = e instanceof Error ? [e.name, e.message].filter(Boolean).join(': ') : '';
  return detail ? `Could not start the recording (${detail}).` : 'Could not start the recording.';
}

/** The default name of a new recording, e.g. "Voice note 4 Dec, 15:30". */
export function defaultVoiceName(now = new Date()): string {
  const day = now.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const time = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `Voice note ${day}, ${time}`;
}

export type RecPhase = 'idle' | 'ready' | 'recording' | 'paused' | 'review';

/** What the browser actually applied (it may ignore a filter it does not have). null = not known. */
export interface AppliedFilters {
  noiseSuppression: boolean | null;
  echoCancellation: boolean | null;
  autoGainControl: boolean | null;
}

export interface RecReview {
  blob: Blob;
  url: string;
  ext: string;
  seconds: number;
}

export interface VoiceRecorder {
  phase: RecPhase;
  /** Seconds recorded so far (paused time does not count). */
  seconds: number;
  /** Bytes recorded so far. */
  bytes: number;
  /** Quality of this recording (starts at the default from Settings, each time the recorder opens). */
  quality: RecQuality;
  setQuality: (q: RecQuality) => void;
  /** The microphone ('' = the system's default, which follows what the computer or phone uses now). */
  deviceId: string;
  setDeviceId: (id: string) => void;
  devices: { id: string; label: string }[];
  applied: AppliedFilters | null;
  /** The microphone level now, 0 to 1 (for the meter; read it as often as needed, it does not re-render). */
  readLevel: () => number;
  review: RecReview | null;
  /** The recording stopped by itself (it reached the size limit). */
  autoStopped: boolean;
  /** There is audio that is not in the note yet (recording, paused or waiting for review): leaving loses it. */
  hasAudio: boolean;
  /** Recording or paused (the microphone is in use). */
  recording: boolean;
  /** Opens the recorder (Ready: the microphone is on so its level shows, nothing is recorded yet). */
  open: () => void;
  /** Closes it without recording (Ready only). */
  close: () => void;
  start: () => void;
  pause: () => void;
  resume: () => void;
  /** Stops recording: the result waits in Review. */
  stop: () => void;
  /** Throws away whatever is there (recording, paused or review) and closes the recorder. */
  cancel: () => void;
  /** Review: puts the recording into the note under this name. */
  add: (name: string) => void;
  /** Review: throws this one away and gets ready for a new one. */
  again: () => void;
  /** The shortcut: starts at once (default microphone and quality), then pauses and resumes. */
  toggle: () => void;
  /** Opens a recording left behind by a closed tab (from this browser's copy) in Review. */
  recover: (id: string) => Promise<boolean>;
}

const MIC_KEY = 'cn-rec-mic';
export const readMic = () => {
  try {
    return localStorage.getItem(MIC_KEY) ?? '';
  } catch {
    return '';
  }
};
/** A little room under the limit, so the last chunk can never push a recording over it. */
const STOP_AT = MAX_AUDIO_BYTES - 2 * 1024 * 1024;

/**
 * The voice recorder: Ready (microphone on, level shown) → Recording ⇄ Paused → Review (play, name) → in the note.
 * Nothing is uploaded here: the result goes to `onAdd`, and the note's Save uploads it.
 */
export function useVoiceRecorder(
  onAdd: (blob: Blob, ext: string, name: string) => void,
  onError: (message: string) => void,
  defaultQuality: RecQuality,
  /** The open note's title (stored with the copy kept in this browser, for the message if it has to be recovered). */
  noteTitle: () => string = () => '',
  /** Keep a copy in this browser while recording (Settings → Media; off by default). */
  keepCopy = false,
): VoiceRecorder {
  const [phase, setPhase] = useState<RecPhase>('idle');
  const [seconds, setSeconds] = useState(0);
  const [bytes, setBytes] = useState(0);
  const [quality, setQualityState] = useState<RecQuality>(defaultQuality);
  const [deviceId, setDeviceIdState] = useState<string>(readMic);
  const [devices, setDevices] = useState<{ id: string; label: string }[]>([]);
  const [applied, setApplied] = useState<AppliedFilters | null>(null);
  const [review, setReview] = useState<RecReview | null>(null);
  const [autoStopped, setAutoStopped] = useState(false);

  const stream = useRef<MediaStream | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const size = useRef(0);
  const discard = useRef(false);
  const busy = useRef(false); // getting the microphone
  const timer = useRef(0);
  const elapsed = useRef(0); // ms recorded before the current run
  const runStart = useRef(0); // when the current run started (0 = paused / not recording)
  const audio = useRef<{ ctx: AudioContext; analyser: AnalyserNode; buf: Uint8Array } | null>(null);
  const phaseRef = useRef<RecPhase>('idle');
  phaseRef.current = phase;
  const qualityRef = useRef(quality);
  qualityRef.current = quality;
  const deviceRef = useRef(deviceId);
  deviceRef.current = deviceId;
  const cb = useRef({ onAdd, onError, defaultQuality, noteTitle, keepCopy });
  cb.current = { onAdd, onError, defaultQuality, noteTitle, keepCopy };
  /** This recording's copy in the browser (kept until it is added, discarded or cancelled). */
  const backup = useRef<{ id: string; seq: number; chain: Promise<void> } | null>(null);
  const forgetBackup = () => {
    const b = backup.current;
    backup.current = null;
    if (b) void b.chain.then(() => recBackup.remove(b.id));
  };

  const tick = () => {
    const ms = elapsed.current + (runStart.current ? Date.now() - runStart.current : 0);
    setSeconds(Math.floor(ms / 1000));
  };

  const releaseMic = useCallback(() => {
    window.clearInterval(timer.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (audio.current) void audio.current.ctx.close().catch(() => undefined);
    audio.current = null;
  }, []);

  const listDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices?.enumerateDevices?.();
      if (!all) return;
      const mics = all.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
      setDevices(mics.map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` })));
    } catch {
      /* no list: only "System default" is offered */
    }
  }, []);

  /** Turns the microphone on with the chosen device and quality (and the level meter). */
  const getMic = useCallback(async (): Promise<MediaStream | null> => {
    if (!navigator.mediaDevices?.getUserMedia || !pickRecordingFormat()) {
      cb.current.onError('Voice recording is not supported in this browser. Use a recent Chrome, Edge, Firefox or Safari over HTTPS.');
      return null;
    }
    const p = REC_PRESETS[qualityRef.current];
    const base: MediaTrackConstraints = {
      noiseSuppression: p.noiseSuppression,
      echoCancellation: p.echoCancellation,
      autoGainControl: p.autoGainControl,
      channelCount: { ideal: p.channels },
    };
    const id = deviceRef.current;
    let s: MediaStream;
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: id ? { ...base, deviceId: { exact: id } } : base });
    } catch (e) {
      // the chosen microphone is not there any more (unplugged): use the system's default
      const n = errName(e);
      if (id && (n === 'OverconstrainedError' || n === 'NotFoundError')) {
        setDeviceIdState('');
        s = await getFallback(base);
      } else if (!id && n === 'OverconstrainedError') {
        s = await getFallback(base); // a filter or channel setting this microphone cannot meet: plain audio still records
      } else throw e;
    }
    releaseMic();
    stream.current = s;
    const track = s.getAudioTracks?.()[0];
    const st = (track?.getSettings?.() ?? {}) as MediaTrackSettings;
    const known = (v: unknown) => (typeof v === 'boolean' ? v : null);
    setApplied({ noiseSuppression: known(st.noiseSuppression), echoCancellation: known(st.echoCancellation), autoGainControl: known(st.autoGainControl) });
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) {
        const ctx = new AC();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        ctx.createMediaStreamSource(s).connect(analyser);
        audio.current = { ctx, analyser, buf: new Uint8Array(analyser.fftSize) };
      }
    } catch {
      audio.current = null; // no meter, the recording still works
    }
    void listDevices();
    return s;
  }, [listDevices, releaseMic]);

  const reset = () => {
    elapsed.current = 0;
    runStart.current = 0;
    size.current = 0;
    chunks.current = [];
    setSeconds(0);
    setBytes(0);
    setAutoStopped(false);
  };

  const dropReview = useCallback(() => {
    setReview((r) => {
      if (r) URL.revokeObjectURL(r.url);
      return null;
    });
  }, []);

  const open = useCallback(() => {
    if (phaseRef.current !== 'idle' || busy.current) return;
    busy.current = true;
    setQualityState(cb.current.defaultQuality);
    qualityRef.current = cb.current.defaultQuality;
    reset();
    void getMic()
      .then((s) => {
        if (s) setPhase('ready');
      })
      .catch((e) => cb.current.onError(micErrorMessage(e)))
      .finally(() => {
        busy.current = false;
      });
  }, [getMic]);

  const beginRecording = useCallback((s: MediaStream) => {
    const fmt = pickRecordingFormat()!;
    const r = new MediaRecorder(s, { mimeType: fmt.mime, audioBitsPerSecond: REC_PRESETS[qualityRef.current].kbps * 1000 });
    discard.current = false;
    chunks.current = [];
    size.current = 0;
    forgetBackup();
    const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const now = Date.now();
    backup.current = cb.current.keepCopy
      ? {
          id,
          seq: 0,
          chain: recBackup.start({ id, started: now, updated: now, mime: fmt.mime.split(';')[0], ext: fmt.ext, seconds: 0, bytes: 0, note: cb.current.noteTitle() }),
        }
      : null;
    r.ondataavailable = (ev) => {
      if (!ev.data || ev.data.size === 0) return;
      chunks.current.push(ev.data);
      size.current += ev.data.size;
      setBytes(size.current);
      // the same piece goes into this browser's copy (in order), so a closed tab does not lose the recording
      const b = backup.current;
      if (b && b.id === id && !discard.current) {
        const seq = b.seq++;
        const secs = Math.floor((elapsed.current + (runStart.current ? Date.now() - runStart.current : 0)) / 1000);
        const total = size.current;
        const data = ev.data;
        b.chain = b.chain.then(() => recBackup.add(id, seq, data, secs, total));
      }
      if (size.current >= STOP_AT && r.state !== 'inactive') {
        setAutoStopped(true);
        r.stop();
      }
    };
    r.onerror = () => {
      discard.current = true;
      cb.current.onError('The recording failed. Please try again.');
      rec.current = null;
      releaseMic();
      setPhase('idle');
    };
    r.onstop = () => {
      if (runStart.current) elapsed.current += Date.now() - runStart.current;
      runStart.current = 0;
      tick();
      const parts = chunks.current;
      chunks.current = [];
      rec.current = null;
      releaseMic();
      if (discard.current) {
        forgetBackup();
        setPhase('idle');
        return;
      }
      const blob = new Blob(parts, { type: fmt.mime.split(';')[0] });
      if (blob.size === 0) {
        cb.current.onError('Nothing was recorded.');
        setPhase('idle');
        return;
      }
      setReview({ blob, url: URL.createObjectURL(blob), ext: fmt.ext, seconds: Math.floor(elapsed.current / 1000) });
      setPhase('review');
    };
    rec.current = r;
    r.start(1000);
    elapsed.current = 0;
    runStart.current = Date.now();
    setSeconds(0);
    setBytes(0);
    window.clearInterval(timer.current);
    timer.current = window.setInterval(tick, 250);
    setPhase('recording');
  }, [releaseMic]);

  const start = useCallback(() => {
    const ph = phaseRef.current;
    if (ph === 'ready' && stream.current) {
      beginRecording(stream.current);
      return;
    }
    if (ph !== 'idle' || busy.current) return;
    // straight from idle (the shortcut): default microphone and quality
    busy.current = true;
    setQualityState(cb.current.defaultQuality);
    qualityRef.current = cb.current.defaultQuality;
    reset();
    void getMic()
      .then((s) => {
        if (s) beginRecording(s);
      })
      .catch((e) => cb.current.onError(micErrorMessage(e)))
      .finally(() => {
        busy.current = false;
      });
  }, [beginRecording, getMic]);

  const pause = useCallback(() => {
    const r = rec.current;
    if (!r || r.state !== 'recording') return;
    r.pause();
    if (runStart.current) elapsed.current += Date.now() - runStart.current;
    runStart.current = 0;
    tick();
    setPhase('paused');
  }, []);

  const resume = useCallback(() => {
    const r = rec.current;
    if (!r || r.state !== 'paused') return;
    r.resume();
    runStart.current = Date.now();
    setPhase('recording');
  }, []);

  const stop = useCallback(() => {
    const r = rec.current;
    if (r && r.state !== 'inactive') r.stop();
  }, []);

  const cancel = useCallback(() => {
    const r = rec.current;
    discard.current = true;
    if (r && r.state !== 'inactive') r.stop(); // onstop closes everything
    else {
      rec.current = null;
      releaseMic();
      setPhase('idle');
    }
    dropReview();
    forgetBackup();
    reset();
  }, [dropReview, releaseMic]);

  const close = useCallback(() => {
    if (phaseRef.current !== 'ready') return;
    releaseMic();
    setPhase('idle');
  }, [releaseMic]);

  const add = useCallback(
    (name: string) => {
      if (!review) return;
      cb.current.onAdd(review.blob, review.ext, name.replace(/\s+/g, ' ').trim() || defaultVoiceName());
      forgetBackup();
      dropReview();
      reset();
      setPhase('idle');
    },
    [review, dropReview],
  );

  const again = useCallback(() => {
    forgetBackup();
    dropReview();
    reset();
    setPhase('idle');
    phaseRef.current = 'idle';
    open();
  }, [dropReview, open]);

  // a different microphone or quality while Ready: the microphone is opened again with it
  const reopen = useCallback(() => {
    if (phaseRef.current !== 'ready' || busy.current) return;
    busy.current = true;
    void getMic()
      .catch((e) => {
        cb.current.onError(micErrorMessage(e));
        releaseMic();
        setPhase('idle');
      })
      .finally(() => {
        busy.current = false;
      });
  }, [getMic, releaseMic]);

  const setQuality = useCallback(
    (q: RecQuality) => {
      if (phaseRef.current !== 'ready' && phaseRef.current !== 'idle') return; // fixed once recording
      setQualityState(q);
      qualityRef.current = q;
      reopen();
    },
    [reopen],
  );

  const setDeviceId = useCallback(
    (id: string) => {
      if (phaseRef.current !== 'ready' && phaseRef.current !== 'idle') return;
      setDeviceIdState(id);
      deviceRef.current = id;
      try {
        if (id) localStorage.setItem(MIC_KEY, id);
        else localStorage.removeItem(MIC_KEY);
      } catch {
        /* remembered for this page only */
      }
      reopen();
    },
    [reopen],
  );

  const toggle = useCallback(() => {
    const ph = phaseRef.current;
    if (ph === 'idle' || ph === 'ready') start();
    else if (ph === 'recording') pause();
    else if (ph === 'paused') resume();
  }, [start, pause, resume]);

  const recover = useCallback(async (id: string) => {
    if (phaseRef.current !== 'idle') return false;
    const got = await recBackup.load(id);
    if (!got || phaseRef.current !== 'idle') return false;
    backup.current = { id, seq: 0, chain: Promise.resolve() };
    elapsed.current = got.session.seconds * 1000;
    setSeconds(got.session.seconds);
    setBytes(got.blob.size);
    setReview({ blob: got.blob, url: URL.createObjectURL(got.blob), ext: got.session.ext, seconds: got.session.seconds });
    setPhase('review');
    return true;
  }, []);

  const readLevel = useCallback(() => {
    const a = audio.current;
    if (!a || phaseRef.current === 'paused') return 0;
    a.analyser.getByteTimeDomainData(a.buf as Uint8Array<ArrayBuffer>);
    let sum = 0;
    for (const v of a.buf) {
      const x = (v - 128) / 128;
      sum += x * x;
    }
    return Math.min(1, Math.sqrt(sum / a.buf.length) * 4);
  }, []);

  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => void listDevices();
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, [listDevices]);

  useEffect(
    () => () => {
      discard.current = true;
      if (rec.current && rec.current.state !== 'inactive') rec.current.stop();
      stream.current?.getTracks().forEach((t) => t.stop());
      window.clearInterval(timer.current);
    },
    [],
  );

  return {
    phase,
    seconds,
    bytes,
    quality,
    setQuality,
    deviceId,
    setDeviceId,
    devices,
    applied,
    readLevel,
    review,
    autoStopped,
    hasAudio: phase === 'recording' || phase === 'paused' || phase === 'review',
    recording: phase === 'recording' || phase === 'paused',
    open,
    close,
    start,
    pause,
    resume,
    stop,
    cancel,
    add,
    again,
    toggle,
    recover,
  };
}
