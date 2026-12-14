/** Shared by the Worker and the app: Tidy up / Summarize / Bullet points (Workers AI), the word limits, and the cost estimate. */

export type RewriteMode = 'tidy' | 'summarize' | 'bullets';
export const REWRITE_MODES: readonly RewriteMode[] = ['tidy', 'summarize', 'bullets'];
export const REWRITE_LABELS: Record<RewriteMode, string> = { tidy: 'Tidy up', summarize: 'Summarize', bullets: 'Bullet points' };

/** The longest text one request may hold, in words. The Settings choice is kept between these. */
export const AI_WORDS_MIN = 500;
export const AI_WORDS_MAX = 20000;
export const AI_WORDS_DEFAULT = 3000;
export const AI_WORDS_PRESETS: readonly number[] = [1000, 3000, 5000, 10000];

/** The free daily allowance of Workers AI, in neurons (shared with Voice typing and Transcribe). */
export const FREE_NEURONS_PER_DAY = 10000;

/** The text is sent to the model in pieces of about this many words (a long result does not fit one answer). */
export const REWRITE_CHUNK_WORDS = 1200;

/** The words of a text, the way a person counts them. */
export function countWords(text: string): number {
  const m = text.match(/\S+/g);
  return m ? m.length : 0;
}

/**
 * The models the person can pick in Settings (Workers AI), cheapest first. `neurons` is measured: the same 287-word note (1,666
 * characters) run once through Tidy up, Summarize and Bullet points, December 2026.
 */
export interface AiModel {
  id: string;
  /** Short name for the list. */
  name: string;
  maker: string;
  neurons: number;
}
export const AI_MODELS: AiModel[] = [
  { id: '@cf/ibm-granite/granite-4.0-h-micro', name: 'Granite 4.0 micro', maker: 'IBM', neurons: 11.25 },
  { id: '@cf/google/gemma-4-26b-a4b-it', name: 'Gemma 4', maker: 'Google', neurons: 39.28 },
  { id: '@cf/meta/llama-3.1-8b-instruct-fp8-fast', name: 'Llama 3.1 8B', maker: 'Meta', neurons: 40 },
  { id: '@cf/mistralai/mistral-small-3.1-24b-instruct', name: 'Mistral Small 3.1', maker: 'Mistral AI', neurons: 96.93 },
];
export const AI_MODEL_DEFAULT = '@cf/google/gemma-4-26b-a4b-it';
export const isAiModel = (id: unknown): id is string => typeof id === 'string' && AI_MODELS.some((m) => m.id === id);

/**
 * A rough cost in Workers AI "neurons" (the free allowance is 10,000 a day). Tidy up writes back about as much as it gets (the dear
 * part), a summary or a list much less. The shape below gives about 90 neurons for the 287-word sample, and is scaled to each model by what was
 * measured for it (AI_MODELS). Each request also costs a small fixed amount (the instructions). A long
 * text is sent in pieces of about REWRITE_CHUNK_WORDS words, and a summary or list of several pieces needs one more request. An
 * estimate, not a measured number.
 */
export function estimateNeurons(words: number, mode: RewriteMode, model: string = AI_MODEL_DEFAULT): number {
  const perWord = mode === 'tidy' ? 0.14 : mode === 'summarize' ? 0.06 : 0.085;
  const pieces = Math.max(1, Math.ceil(words / REWRITE_CHUNK_WORDS));
  const requests = pieces + (mode !== 'tidy' && pieces > 1 ? 1 : 0);
  const scale = (AI_MODELS.find((m) => m.id === model)?.neurons ?? 90) / 90;
  return Math.max(1, Math.round((requests * 4 + words * perWord) * scale));
}

/** Cuts a text into pieces of at most about `limit` words, only at paragraph ends (or at line ends / sentence ends inside a very long paragraph). */
export function splitForRewrite(text: string, limit = REWRITE_CHUNK_WORDS): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let curWords = 0;
  const flush = () => {
    if (cur.length) out.push(cur.join('\n\n'));
    cur = [];
    curWords = 0;
  };
  for (const para of text.split(/\n{2,}/)) {
    const p = para.trim();
    if (!p) continue;
    const w = countWords(p);
    if (w > limit) {
      flush();
      // one huge paragraph: cut it at sentence ends
      let piece: string[] = [];
      let pw = 0;
      for (const s of p.split(/(?<=[.!?।…])\s+/)) {
        const sw = countWords(s);
        if (pw + sw > limit && piece.length) {
          out.push(piece.join(' '));
          piece = [];
          pw = 0;
        }
        piece.push(s);
        pw += sw;
      }
      if (piece.length) out.push(piece.join(' '));
      continue;
    }
    if (curWords + w > limit) flush();
    cur.push(p);
    curWords += w;
  }
  flush();
  return out;
}
