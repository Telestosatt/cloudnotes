/**
 * Workers AI from outside Cloudflare: the same models through Cloudflare's web API, with the same `run(model, input)`
 * shape the Worker gets from its AI binding. The answer is unwrapped, so the app's code sees exactly what the binding returns.
 * The free daily allowance of the Cloudflare account applies as before.
 */
export interface WorkersAi {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

interface ApiReply {
  success?: boolean;
  result?: unknown;
  errors?: { code?: number; message?: string }[];
}

const TIMEOUT_MS = 120_000;

export function createWorkersAi(accountId: string, apiToken: string, fetchImpl: typeof fetch = fetch): WorkersAi {
  if (!/^[0-9a-f]{32}$/i.test(accountId)) throw new Error('CF_ACCOUNT_ID must be the 32-character account ID shown in the Cloudflare dashboard.');
  return {
    async run(model, input) {
      // model names look like @cf/meta/llama-3.1-8b-instruct: the slashes and @ stay as they are in the address
      const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (e) {
        throw new Error(`Workers AI could not be reached: ${e instanceof Error ? e.message : String(e)}`);
      }
      let body: ApiReply | null = null;
      try {
        body = (await res.json()) as ApiReply;
      } catch {
        /* not JSON: handled below */
      }
      if (!res.ok || !body || body.success === false) {
        const detail = body?.errors?.map((e) => e.message).filter(Boolean).join('; ') || `HTTP ${res.status}`;
        // the app turns messages with words like "limit" or "quota" into a friendly "allowance used up" note, so keep the words
        throw new Error(res.status === 429 ? `Rate limit: ${detail}` : detail);
      }
      return body.result;
    },
  };
}
