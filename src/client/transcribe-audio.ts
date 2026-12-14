/**
 * Turning a voice note into text: the browser decodes the file (whatever its format), it is cut into short pieces at the quietest
 * moments (never in the middle of a word), each piece goes to the Worker as a small 16 kHz WAV, and the texts come back as paragraphs.
 * The pure parts (cutting, WAV, paragraphs) are separate functions so they can be tested without a browser.
 */
export const RATE = 16000;
/** About how long one piece is, and how far either way the cut may move to find a quiet moment (seconds). */
export const PIECE_SECONDS = 50;
export const SEARCH_SECONDS = 8;
/** The longest recording that is accepted (decoded audio is kept in memory while it is cut up). */
export const MAX_MINUTES = 60;
/** Pieces quieter than this (average level) are skipped: nothing was said, and silence makes Whisper invent words. */
const SILENT = 0.003;

export interface Piece {
  start: number;
  end: number;
}

/** Cuts `n` samples into pieces of about `target` samples, each cut placed at the quietest 50 ms within `search` samples. */
export function planPieces(samples: Float32Array, target = PIECE_SECONDS * RATE, search = SEARCH_SECONDS * RATE): Piece[] {
  const n = samples.length;
  if (n === 0) return [];
  const out: Piece[] = [];
  const win = Math.round(RATE * 0.05);
  let start = 0;
  while (n - start > target + search) {
    const from = start + target - search;
    const to = start + target + search;
    let best = start + target;
    let bestLevel = Infinity;
    for (let at = from; at + win <= to; at += win) {
      let sum = 0;
      for (let i = at; i < at + win; i++) sum += Math.abs(samples[i]);
      if (sum < bestLevel) {
        bestLevel = sum;
        best = at + (win >> 1);
      }
    }
    out.push({ start, end: best });
    start = best;
  }
  out.push({ start, end: n });
  return out;
}

/** Average level of a stretch of samples (0 = silence). */
export function level(samples: Float32Array, start: number, end: number): number {
  if (end <= start) return 0;
  let sum = 0;
  for (let i = start; i < end; i++) sum += Math.abs(samples[i]);
  return sum / (end - start);
}
export const isSilent = (samples: Float32Array, p: Piece) => level(samples, p.start, p.end) < SILENT;

/** 16-bit mono WAV. */
export function encodeWav(samples: Float32Array, start = 0, end = samples.length, rate = RATE): Uint8Array {
  const count = Math.max(0, end - start);
  const out = new Uint8Array(44 + count * 2);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  text(0, 'RIFF');
  v.setUint32(4, 36 + count * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, 'data');
  v.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const s = Math.max(-1, Math.min(1, samples[start + i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return out;
}

/** The texts of the pieces as paragraphs: one per piece, and a long piece is split at sentence ends. */
export function toParagraphs(texts: string[], maxChars = 600): string[] {
  const out: string[] = [];
  for (const raw of texts) {
    const t = raw.replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (t.length <= maxChars) {
      out.push(t);
      continue;
    }
    const sentences = t.match(/[^.!?।。？！]+[.!?।。？！]+["”')\]]*\s*|[^.!?।。？！]+$/g) ?? [t];
    let cur = '';
    for (const s of sentences) {
      if (cur && cur.length + s.length > maxChars * 0.7) {
        out.push(cur.trim());
        cur = '';
      }
      cur += s;
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out;
}

/** Decodes any audio the browser can play to 16 kHz mono samples. Throws when the browser cannot read the file. */
export async function decodeTo16k(data: ArrayBuffer): Promise<Float32Array> {
  const Ctx: typeof AudioContext | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) throw new Error('This browser cannot read audio files here.');
  let ctx: AudioContext;
  try {
    ctx = new Ctx({ sampleRate: RATE });
  } catch {
    ctx = new Ctx();
  }
  try {
    const buf = await ctx.decodeAudioData(data);
    const ch = buf.numberOfChannels;
    const len = buf.length;
    const mono = new Float32Array(len);
    for (let c = 0; c < ch; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) mono[i] += d[i] / ch;
    }
    if (buf.sampleRate === RATE) return mono;
    // this browser would not decode at 16 kHz: resample by averaging (voice needs nothing better)
    const ratio = buf.sampleRate / RATE;
    const outLen = Math.floor(len / ratio);
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const a = Math.floor(i * ratio);
      const b = Math.max(a + 1, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = a; j < b && j < len; j++) sum += mono[j];
      out[i] = sum / (b - a);
    }
    return out;
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

export class TranscribeCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

export interface TranscribeOptions {
  lang: string;
  signal?: AbortSignal;
  /** Called after every piece: how many are done of how many (silent ones count as done). */
  onProgress?: (done: number, total: number) => void;
  /** Sends one WAV piece and returns its text. */
  send: (wav: Uint8Array, lang: string, signal?: AbortSignal) => Promise<string>;
  /** Replaceable for tests. */
  decode?: (data: ArrayBuffer) => Promise<Float32Array>;
}

/** Transcribes a whole recording. Resolves with the paragraphs (empty when nothing was said). */
export async function transcribeAudio(data: ArrayBuffer, o: TranscribeOptions): Promise<string[]> {
  const samples = await (o.decode ?? decodeTo16k)(data);
  if (samples.length / RATE > MAX_MINUTES * 60) throw new Error(`This recording is longer than ${MAX_MINUTES} minutes.`);
  const pieces = planPieces(samples);
  const texts: string[] = [];
  o.onProgress?.(0, pieces.length);
  for (let i = 0; i < pieces.length; i++) {
    if (o.signal?.aborted) throw new TranscribeCancelled();
    const p = pieces[i];
    if (!isSilent(samples, p)) texts.push(await o.send(encodeWav(samples, p.start, p.end), o.lang, o.signal));
    if (o.signal?.aborted) throw new TranscribeCancelled();
    o.onProgress?.(i + 1, pieces.length);
  }
  return toParagraphs(texts);
}
