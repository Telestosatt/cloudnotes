/**
 * Voice typing: listen with the microphone, and when it is stopped turn the speech into text (the same pipeline as Transcribe) and hand
 * the text to the note. Nothing is saved as a file. The audio is kept in memory only until its text is in, so a failed attempt can be
 * tried again without losing what was said.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { errName, micErrorMessage, pickRecordingFormat, readMic } from './recorder';
import { TranscribeCancelled, transcribeAudio } from './transcribe-audio';
import { lastLang, saveLang } from './transcribe-ui';

export type VtPhase = 'idle' | 'starting' | 'listening' | 'paused' | 'working' | 'error';

export interface VoiceTyping {
  phase: VtPhase;
  /** Seconds listened so far (paused time does not count). */
  seconds: number;
  /** The longest take, in seconds. */
  maxSeconds: number;
  lang: string;
  setLang: (code: string) => void;
  /** While working: pieces done of pieces in all. */
  progress: { done: number; total: number };
  error: string;
  readLevel: () => number;
  /** Start listening (needs a marked place in the note). */
  start: () => void;
  /** Stop listening and turn it into text (also from Paused). */
  stop: () => void;
  /** Listening, or paused: stops recording for a moment, and goes on after Resume. */
  pause: () => void;
  resume: () => void;
  /** Throw it all away. */
  cancel: () => void;
  /** After an error: send the same recording again. */
  retry: () => void;
  /** The shortcut: starts, and a second press stops. */
  toggle: () => void;
  /** Something is going on (or waiting to be tried again): leaving the page would lose it. */
  active: boolean;
}

export interface VoiceTypingOptions {
  /** Longest take in seconds. */
  maxSeconds: number;
  /** Marks the place for the text. False when there is none (the message tells the person what to do). */
  begin: () => boolean;
  /** The text is ready. */
  deliver: (text: string) => void;
  /** Nothing was said. */
  empty: () => void;
  /** It is over without text (cancelled, or the microphone failed): forget the marked place. */
  abandon: () => void;
  onError: (message: string) => void;
}

/** Whatever the browser's Blob offers to read it as bytes (older engines have no arrayBuffer()). */
export function blobBytes(b: Blob): Promise<ArrayBuffer> {
  if (typeof b.arrayBuffer === 'function') return b.arrayBuffer();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as ArrayBuffer);
    r.onerror = () => reject(r.error ?? new Error('Could not read the recording.'));
    r.readAsArrayBuffer(b);
  });
}

/** A take shorter than this holds nothing worth sending. */
const MIN_SECONDS = 0.6;

export function useVoiceTyping(o: VoiceTypingOptions): VoiceTyping {
  const [phase, setPhase] = useState<VtPhase>('idle');
  const [seconds, setSeconds] = useState(0);
  const [lang, setLangState] = useState(lastLang);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState('');

  const phaseRef = useRef<VtPhase>('idle');
  phaseRef.current = phase;
  const cb = useRef(o);
  cb.current = o;
  const langRef = useRef(lang);
  langRef.current = lang;
  const run = useRef(0); // changes whenever the take is cancelled, so a late microphone answer is ignored
  const stream = useRef<MediaStream | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const discard = useRef(false);
  const elapsed = useRef(0); // ms listened before the current run
  const runStart = useRef(0); // when the current run started (0 = paused / not listening)
  const heard = () => elapsed.current + (runStart.current ? Date.now() - runStart.current : 0);
  const timer = useRef(0);
  const audio = useRef<{ ctx: AudioContext; analyser: AnalyserNode; buf: Uint8Array } | null>(null);
  const kept = useRef<Blob | null>(null);
  const ctl = useRef<AbortController | null>(null);

  const release = useCallback(() => {
    window.clearInterval(timer.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (audio.current) void audio.current.ctx.close().catch(() => undefined);
    audio.current = null;
  }, []);

  const transcribe = useCallback(async (blob: Blob) => {
    kept.current = blob;
    setError('');
    setProgress({ done: 0, total: 0 });
    setPhase('working');
    const c = new AbortController();
    ctl.current = c;
    try {
      const data = await blobBytes(blob);
      const paragraphs = await transcribeAudio(data, {
        lang: langRef.current,
        signal: c.signal,
        onProgress: (done, total) => setProgress({ done, total }),
        send: (wav, l, signal) => api.transcribePiece(wav, l, signal),
      });
      if (c.signal.aborted) return;
      const text = paragraphs.join(' ').replace(/\s+/g, ' ').trim();
      kept.current = null;
      setPhase('idle');
      if (text) cb.current.deliver(text);
      else {
        cb.current.empty();
        cb.current.abandon();
      }
    } catch (e) {
      if (e instanceof TranscribeCancelled || c.signal.aborted) return;
      setError(e instanceof Error && e.message ? e.message : 'Voice typing failed.');
      setPhase('error');
    } finally {
      if (ctl.current === c) ctl.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    const r = rec.current;
    if ((phaseRef.current === 'listening' || phaseRef.current === 'paused') && r && r.state !== 'inactive') r.stop();
  }, []);

  const pause = useCallback(() => {
    const r = rec.current;
    if (phaseRef.current !== 'listening' || !r || r.state !== 'recording') return;
    r.pause();
    elapsed.current = heard();
    runStart.current = 0;
    setSeconds(Math.floor(elapsed.current / 1000));
    setPhase('paused');
  }, []);

  const resume = useCallback(() => {
    const r = rec.current;
    if (phaseRef.current !== 'paused' || !r || r.state !== 'paused') return;
    r.resume();
    runStart.current = Date.now();
    setPhase('listening');
  }, []);

  const start = useCallback(async () => {
    if (phaseRef.current !== 'idle') return;
    const fmt = pickRecordingFormat();
    if (!navigator.mediaDevices?.getUserMedia || !fmt) {
      cb.current.onError('Voice typing is not supported in this browser. Use a recent Chrome, Edge, Firefox or Safari over HTTPS.');
      return;
    }
    if (!cb.current.begin()) {
      cb.current.onError('Tap in the note where the words should go, then start voice typing.');
      return;
    }
    const mine = ++run.current;
    setSeconds(0);
    setError('');
    setPhase('starting');
    phaseRef.current = 'starting';
    let s: MediaStream;
    try {
      const id = readMic();
      const base: MediaTrackConstraints = { noiseSuppression: true, echoCancellation: true, autoGainControl: true, channelCount: { ideal: 1 } };
      try {
        s = await navigator.mediaDevices.getUserMedia({ audio: id ? { ...base, deviceId: { exact: id } } : base });
      } catch (e) {
        const n = errName(e);
        if (n !== 'OverconstrainedError' && n !== 'NotFoundError') throw e;
        s = await navigator.mediaDevices.getUserMedia({ audio: true }); // the chosen microphone is gone: the default one
      }
    } catch (e) {
      if (run.current === mine) {
        cb.current.onError(micErrorMessage(e));
        cb.current.abandon();
        setPhase('idle');
      }
      return;
    }
    if (run.current !== mine) {
      s.getTracks().forEach((t) => t.stop()); // cancelled while the browser was asking
      return;
    }
    stream.current = s;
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
      audio.current = null; // no meter; listening still works
    }
    const r = new MediaRecorder(s, { mimeType: fmt.mime, audioBitsPerSecond: 32000 });
    chunks.current = [];
    discard.current = false;
    r.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.current.push(ev.data);
    };
    r.onerror = () => {
      discard.current = true;
      cb.current.onError('Voice typing failed. Please try again.');
      cb.current.abandon();
      rec.current = null;
      release();
      setPhase('idle');
    };
    r.onstop = () => {
      const parts = chunks.current;
      chunks.current = [];
      rec.current = null;
      const took = heard() / 1000;
      release();
      if (discard.current) {
        setPhase('idle');
        return;
      }
      if (took < MIN_SECONDS || parts.length === 0) {
        setPhase('idle');
        cb.current.empty();
        cb.current.abandon();
        return;
      }
      void transcribe(new Blob(parts, { type: fmt.mime.split(';')[0] }));
    };
    rec.current = r;
    elapsed.current = 0;
    runStart.current = Date.now();
    r.start();
    timer.current = window.setInterval(() => {
      const sec = Math.floor(heard() / 1000);
      setSeconds(sec);
      if (sec >= cb.current.maxSeconds) stop(); // the cap: it stops and sends by itself
    }, 250);
    setPhase('listening');
  }, [release, stop, transcribe]);

  const cancel = useCallback(() => {
    run.current++;
    ctl.current?.abort();
    ctl.current = null;
    kept.current = null;
    discard.current = true;
    const r = rec.current;
    if (r && r.state !== 'inactive') r.stop();
    rec.current = null;
    release();
    cb.current.abandon();
    setError('');
    setPhase('idle');
  }, [release]);

  const retry = useCallback(() => {
    if (phaseRef.current === 'error' && kept.current) void transcribe(kept.current);
  }, [transcribe]);

  const toggle = useCallback(() => {
    if (phaseRef.current === 'idle') void start();
    else if (phaseRef.current === 'listening' || phaseRef.current === 'paused') stop();
  }, [start, stop]);

  const setLang = useCallback((code: string) => {
    setLangState(code);
    langRef.current = code;
    saveLang(code);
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

  // leaving the screen: the microphone must not stay on
  useEffect(
    () => () => {
      run.current++;
      discard.current = true;
      ctl.current?.abort();
      const r = rec.current;
      if (r && r.state !== 'inactive') {
        try {
          r.stop();
        } catch {
          /* already stopped */
        }
      }
      release();
    },
    [release],
  );

  return {
    phase,
    seconds,
    maxSeconds: o.maxSeconds,
    lang,
    setLang,
    progress,
    error,
    readLevel,
    start: () => void start(),
    stop,
    pause,
    resume,
    cancel,
    retry,
    toggle,
    active: phase !== 'idle',
  };
}
