import { Env, HttpError } from './env';
import { markAiCall } from './ai-usage';
import { TRANSCRIBE_LANGS, TRANSCRIBE_MAX_BYTES } from '../shared/transcribe';

/** Whisper (Cloudflare Workers AI). One short piece of audio in, its text out. */
export const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';

/** Bytes -> base64 without building one giant string of characters at once. */
export function toBase64(bytes: Uint8Array): string {
  let out = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) out += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(out);
}

/** Reads the text out of whatever shape the model answers with. */
export function textOf(result: unknown): string {
  const r = result as { text?: unknown; response?: unknown } | null;
  const t = typeof r?.text === 'string' ? r.text : typeof r?.response === 'string' ? r.response : '';
  return t.replace(/\s+/g, ' ').trim();
}

/** The language to ask for: a known code, or none (Whisper then detects it). */
export function cleanLang(raw: string | null): string | undefined {
  const v = (raw ?? '').trim().toLowerCase();
  return v && TRANSCRIBE_LANGS.some((l) => l.code === v) ? v : undefined;
}

export async function transcribePiece(env: Env, request: Request, lang: string | undefined): Promise<{ text: string }> {
  if (!env.AI) {
    throw new HttpError(503, 'Transcription is not set up on this server yet. Add the Workers AI binding named AI (see wrangler.jsonc) and deploy again.');
  }
  const size = Number(request.headers.get('Content-Length') ?? NaN);
  if (Number.isFinite(size) && size > TRANSCRIBE_MAX_BYTES) throw new HttpError(413, 'This piece of audio is too big.');
  const buf = new Uint8Array(await request.arrayBuffer());
  if (buf.length === 0) throw new HttpError(400, 'No audio was sent.');
  if (buf.length > TRANSCRIBE_MAX_BYTES) throw new HttpError(413, 'This piece of audio is too big.');
  const input: Record<string, unknown> = { audio: toBase64(buf), task: 'transcribe', vad_filter: true };
  if (lang) input.language = lang;
  try {
    return { text: textOf(await env.AI.run(WHISPER_MODEL, input)) };
  } catch (e) {
    console.error('transcribe failed', e);
    const m = e instanceof Error ? e.message : '';
    if (/limit|quota|capacity|neurons/i.test(m)) throw new HttpError(429, 'Today’s free transcription allowance is used up. Try again tomorrow.');
    throw new HttpError(502, 'The transcription service did not accept this audio.');
  } finally {
    await markAiCall(env); // so the usage card in Settings knows its figures need a fresh look
  }
}
