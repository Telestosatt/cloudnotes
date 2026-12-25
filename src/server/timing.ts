/**
 * Where a request's time went, sent back as a `Server-Timing` header (the browser's Network tab shows it under "Timings", for
 * example `kv;dur=12;desc="3 calls", storage;dur=840;desc="5 calls", total;dur=910`). It holds durations and call counts only,
 * never names, paths or content. `kv` and `storage` add up the waits of every call, so with calls at the same time they can
 * be more than `total`. Storage is counted until the answer's first bytes arrive.
 */
/** One cloud request, as the Logs tab shows it (only kept when the page asks for it). */
export interface TraceCall {
  /** Method, for example PUT. */
  m: string;
  /** Path on the cloud. */
  p: string;
  /** The cloud's answer (0: no answer; see `e`). */
  s: number;
  ms: number;
  /** When the request began, in ms after the server started on the call. */
  t: number;
  /** Why there was no answer: timeout or the connection's error. */
  e?: string;
}

const TRACE_MAX_CALLS = 60;
const TRACE_MAX_HEADER = 6000;

export class Timing {
  private readonly start = Date.now();
  private calls: TraceCall[] = [];
  /** Keep every cloud request of this call (for the Logs tab). Off unless the page asks. */
  constructor(private readonly trace = false) {}
  private kvMs = 0;
  private kvCalls = 0;
  private stMs = 0;
  private stCalls = 0;

  addKv(ms: number): void {
    this.kvMs += ms;
    this.kvCalls++;
  }
  addStorage(ms: number, info?: Omit<TraceCall, 'ms' | 't'>): void {
    this.stMs += ms;
    this.stCalls++;
    if (this.trace && info) {
      this.calls.push({ ...info, p: info.p.slice(0, 160), ms: Math.round(ms), t: Math.max(0, Math.round(Date.now() - ms - this.start)) });
      if (this.calls.length > TRACE_MAX_CALLS) this.calls.shift();
    }
  }
  /** How long the call has been running (ms). */
  elapsed(now = Date.now()): number {
    return Math.round(now - this.start);
  }
  /** The cloud requests so far (the latest ones when there are very many). */
  traceCalls(): TraceCall[] {
    return this.trace ? [...this.calls] : [];
  }
  /** The same list as header text: URL-encoded JSON, cut from the front until it fits. */
  traceHeader(): string {
    const list = this.traceCalls();
    let v = encodeURIComponent(JSON.stringify(list));
    while (v.length > TRACE_MAX_HEADER && list.length > 1) {
      list.shift();
      v = encodeURIComponent(JSON.stringify(list));
    }
    return v;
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
  const trace = t.traceCalls().length ? t.traceHeader() : '';
  try {
    res.headers.set('Server-Timing', v);
    if (trace) res.headers.set('X-Cn-Trace', trace);
    return res;
  } catch {
    const copy = new Response(res.body, res);
    copy.headers.set('Server-Timing', v);
    if (trace) copy.headers.set('X-Cn-Trace', trace);
    return copy;
  }
}
