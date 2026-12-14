/**
 * Two small differences between Cloudflare's runtime and Node, smoothed over so the app's code runs unchanged:
 *  - `crypto.subtle.timingSafeEqual` (a Workers-only function the app uses to compare secrets in constant time);
 *  - `fetch` with a streamed request body needs `duplex: 'half'` in Node (the app streams uploads to the storage server).
 */
import { timingSafeEqual } from 'node:crypto';

export function installShims(): void {
  // Called with ArrayBuffers (a digest) as well as typed arrays; Node's own function takes both but throws when the sizes differ,
  // while the Workers one answers false.
  const subtle = crypto.subtle as unknown as { timingSafeEqual?: (a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView) => boolean };
  subtle.timingSafeEqual ??= (a, b) => a.byteLength === b.byteLength && timingSafeEqual(a as never, b as never);

  const original = globalThis.fetch as typeof fetch & { __cnDuplex?: true };
  if (original.__cnDuplex) return;
  const wrapped = ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body as unknown;
    if (body && typeof body === 'object' && typeof (body as { getReader?: unknown }).getReader === 'function' && !(init as { duplex?: string }).duplex) {
      init = { ...init, duplex: 'half' } as RequestInit;
    }
    return original(input, init);
  }) as typeof fetch & { __cnDuplex?: true };
  wrapped.__cnDuplex = true;
  globalThis.fetch = wrapped;
}
