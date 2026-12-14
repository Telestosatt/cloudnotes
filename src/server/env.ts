import type { Timing } from './timing';

export interface Env {
  /** Set for each API request: where its time goes (see timing.ts). */
  TIMING?: Timing;
  CLOUDNOTES_KV: KVNamespace;
  ASSETS: Fetcher;
  /** Workers AI (Whisper) for the Transcribe button. Optional: without it transcription says it is not set up. */
  /** Optional: the Workers AI text model for Tidy up / Summarize (default: see server/rewrite.ts). */
  REWRITE_MODEL?: string;
  AI?: { run(model: string, input: Record<string, unknown>): Promise<unknown> };
  /** Optional, for the AI usage card (Settings → AI Tools): a Cloudflare API token with only Account Analytics: Read (a secret), and the account ID. */
  CF_ANALYTICS_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
  MASTER_PASSWORD?: string;
  SESSION_SECRET: string;
  /** Optional: raise the per-request size (MB) on a server of your own. Default 95 (Cloudflare Workers free plan). */
  MEDIA_MAX_REQUEST_MB?: string;
  /** Optional: most parts per split file. Default 32 (Cloudflare Workers free plan: 50 storage calls per request). */
  MEDIA_MAX_PARTS?: string;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}
