/**
 * Transcribe jobs: one per voice note, running in the background of the app (they do not depend on Edit mode or on which note is
 * open). A finished job keeps its text until it is put into the note ("ready"); for a saved note the text is also kept on this device,
 * so a reload before it is added does not lose it.
 */
import { TranscribeCancelled, transcribeAudio } from './transcribe-audio';

export type JobStatus = 'running' | 'ready' | 'error';
export type JobPhase = 'loading' | 'decoding' | 'sending';

export interface Job {
  /** noteKey + file */
  key: string;
  /** The open note it belongs to: its ID, or the draft key of a note that is not saved yet. */
  noteKey: string;
  /** The note's ID when it is saved (empty for a draft). */
  noteId: string;
  file: string;
  lang: string;
  status: JobStatus;
  phase: JobPhase;
  done: number;
  total: number;
  paragraphs: string[];
  error: string;
  /** The app has already told the person about the finished text. */
  announced: boolean;
}

const STORE = 'cn-transcripts-ready';
const jobs = new Map<string, Job>();
const controllers = new Map<string, AbortController>();
const listeners = new Set<() => void>();
let version = 0;

const keyOf = (noteKey: string, file: string) => `${noteKey}\n${file}`;
const emit = () => {
  version++;
  for (const fn of [...listeners]) fn();
};

function persist() {
  try {
    const ready = [...jobs.values()].filter((j) => j.status === 'ready' && j.noteId).map((j) => ({ noteKey: j.noteKey, noteId: j.noteId, file: j.file, lang: j.lang, paragraphs: j.paragraphs }));
    if (ready.length) localStorage.setItem(STORE, JSON.stringify(ready));
    else localStorage.removeItem(STORE);
  } catch {
    /* storage can be unavailable: the text then lives only while the app is open */
  }
}

function restore() {
  try {
    const raw = localStorage.getItem(STORE);
    if (!raw) return;
    for (const r of JSON.parse(raw) as Partial<Job>[]) {
      if (typeof r.noteKey !== 'string' || typeof r.file !== 'string' || !Array.isArray(r.paragraphs)) continue;
      const key = keyOf(r.noteKey, r.file);
      jobs.set(key, {
        key,
        noteKey: r.noteKey,
        noteId: typeof r.noteId === 'string' ? r.noteId : r.noteKey,
        file: r.file,
        lang: typeof r.lang === 'string' ? r.lang : '',
        status: 'ready',
        phase: 'sending',
        done: 1,
        total: 1,
        paragraphs: r.paragraphs.filter((p): p is string => typeof p === 'string'),
        error: '',
        announced: false,
      });
    }
  } catch {
    /* ignore a damaged copy */
  }
}
restore();

export interface StartOptions {
  noteKey: string;
  noteId: string;
  file: string;
  lang: string;
  /** Reads the audio file (from the browser's copy or the cloud storage). */
  load: () => Promise<ArrayBuffer>;
  send: (wav: Uint8Array, lang: string, signal?: AbortSignal) => Promise<string>;
  decode?: (data: ArrayBuffer) => Promise<Float32Array>;
}

export const transcribeJobs = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  getVersion: () => version,
  get: (noteKey: string, file: string): Job | undefined => jobs.get(keyOf(noteKey, file)),
  byKey: (key: string): Job | undefined => jobs.get(key),
  all: (): Job[] => [...jobs.values()],
  /** Jobs of a note that are running now. */
  running: (noteKey?: string): Job[] => [...jobs.values()].filter((j) => j.status === 'running' && (noteKey === undefined || j.noteKey === noteKey)),

  start(o: StartOptions): Job {
    const key = keyOf(o.noteKey, o.file);
    controllers.get(key)?.abort();
    const ctl = new AbortController();
    controllers.set(key, ctl);
    const job: Job = { key, noteKey: o.noteKey, noteId: o.noteId, file: o.file, lang: o.lang, status: 'running', phase: 'loading', done: 0, total: 0, paragraphs: [], error: '', announced: false };
    jobs.set(key, job);
    emit();
    void (async () => {
      try {
        const data = await o.load();
        if (ctl.signal.aborted) throw new TranscribeCancelled();
        job.phase = 'decoding';
        emit();
        const paragraphs = await transcribeAudio(data, {
          lang: o.lang,
          signal: ctl.signal,
          decode: o.decode,
          send: o.send,
          onProgress: (done, total) => {
            job.phase = 'sending';
            job.done = done;
            job.total = total;
            emit();
          },
        });
        if (ctl.signal.aborted) throw new TranscribeCancelled();
        job.status = 'ready';
        job.paragraphs = paragraphs;
        persist();
      } catch (e) {
        if (e instanceof TranscribeCancelled || ctl.signal.aborted) {
          if (jobs.get(key) === job) jobs.delete(key);
        } else {
          job.status = 'error';
          job.error = e instanceof Error && e.message ? e.message : 'Transcription failed.';
        }
      } finally {
        if (controllers.get(key) === ctl) controllers.delete(key);
        emit();
      }
    })();
    return job;
  },

  /** Stops a running job and forgets it. */
  cancel(noteKey: string, file: string) {
    const key = keyOf(noteKey, file);
    controllers.get(key)?.abort();
    controllers.delete(key);
    if (jobs.delete(key)) {
      persist();
      emit();
    }
  },

  /** Forgets a job (its text was put into the note, or the person does not want it). */
  remove(key: string) {
    controllers.get(key)?.abort();
    controllers.delete(key);
    if (jobs.delete(key)) {
      persist();
      emit();
    }
  },

  markAnnounced(key: string) {
    const j = jobs.get(key);
    if (j) j.announced = true;
  },

  /** Stops every running job of a note (the note was closed without saving, or its voice note was removed). */
  cancelNote(noteKey: string) {
    for (const j of this.running(noteKey)) this.cancel(j.noteKey, j.file);
  },
};
