/**
 * Where a request's time went, sent back as a `Server-Timing` header (the browser's Network tab shows it under "Timings", for
 * example `kv;dur=12;desc="3 calls", storage;dur=840;desc="5 calls", total;dur=910`). It holds durations and call counts only,
 * never names, paths or content. `kv` and `storage` add up the waits of every call, so with calls at the same time they can
 * be more than `total`. Storage is counted until the answer's first bytes arrive.
 */
export class Timing {
  private readonly start = Date.now();
  private kvMs = 0;
  private kvCalls = 0;
  private stMs = 0;
  private stCalls = 0;

  addKv(ms: number): void {
    this.kvMs += ms;
    this.kvCalls++;
  }
  addStorage(ms: number): void {
    this.stMs += ms;
    this.stCalls++;
  }
  header(now = Date.now()): string {
    const part = (name: string, ms: number, calls: number) => `${name};dur=${Math.round(ms)};desc="${calls} call${calls === 1 ? '' : 's'}"`;
    const out: string[] = [];
    if (this.kvCalls) out.push(part('kv', this.kvMs, this.kvCalls));
    if (this.stCalls) out.push(part('storage', this.stMs, this.stCalls));
    out.push(`total;dur=${Math.round(now - this.start)}`);
    return out.join(', ');
  }
}

/** The same KV namespace, with the time of each call added to `t`. Everything else passes straight through. */
export function timedKv(kv: KVNamespace, t: Timing): KVNamespace {
  return new Proxy(kv, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => {
        const s = Date.now();
        const r = (v as (...a: unknown[]) => unknown).apply(target, args);
        return Promise.resolve(r).finally(() => t.addKv(Date.now() - s));
      };
    },
  });
}

/** Adds the header to a response (a copy is made when the response's own headers cannot be changed). */
export function withTiming(res: Response, t: Timing): Response {
  const v = t.header();
  try {
    res.headers.set('Server-Timing', v);
    return res;
  } catch {
    const copy = new Response(res.body, res);
    copy.headers.set('Server-Timing', v);
    return copy;
  }
}
