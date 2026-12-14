/**
 * The web server of the Docker version: it hands each request to the very same `fetch(request, env)` the Cloudflare Worker uses,
 * with the Cloudflare pieces replaced (see kv.ts, assets.ts, workers-ai.ts). Nothing of the app itself is changed.
 */
import http from 'node:http';
import { Readable } from 'node:stream';
import worker from '../src/index';
import type { Env } from '../src/server/env';
import type { Assets } from './assets';
import type { SqliteKV } from './kv';
import type { WorkersAi } from './workers-ai';

export interface ServerOptions {
  kv: SqliteKV;
  assets: Assets;
  ai?: WorkersAi;
  /** Secrets and limits, named as in the Worker (MASTER_PASSWORD, SESSION_SECRET, REWRITE_MODEL, CF_ANALYTICS_TOKEN, CF_ACCOUNT_ID, MEDIA_MAX_*). */
  vars: Partial<Record<'MASTER_PASSWORD' | 'SESSION_SECRET' | 'REWRITE_MODEL' | 'CF_ANALYTICS_TOKEN' | 'CF_ACCOUNT_ID' | 'MEDIA_MAX_REQUEST_MB' | 'MEDIA_MAX_PARTS', string>>;
  /** True only when a proxy you control (nginx) sits in front and sets X-Forwarded-For / X-Forwarded-Proto itself. */
  trustProxy: boolean;
  /** The address people use, e.g. https://notes.example.com. When set, it decides the origin the app checks requests against. */
  publicUrl?: string;
}

const NO_BODY = new Set(['GET', 'HEAD']);

/** The visitor's address: what the proxy saw (last entry, the one our own proxy added), otherwise the socket. */
export function clientIp(req: http.IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const last = (Array.isArray(xff) ? xff.join(',') : xff ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .pop();
    if (last) return last;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function requestUrl(req: http.IncomingMessage, o: ServerOptions): string {
  if (o.publicUrl) return new URL(req.url ?? '/', o.publicUrl).toString();
  const xfp = o.trustProxy ? String(req.headers['x-forwarded-proto'] ?? '').split(',').pop()?.trim() : '';
  const proto = xfp === 'https' || xfp === 'http' ? xfp : 'http';
  return new URL(req.url ?? '/', `${proto}://${req.headers.host ?? 'localhost'}`).toString();
}

export function toRequest(req: http.IncomingMessage, o: ServerOptions, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else headers.set(k, v);
  }
  // never believe a client that claims its own address
  headers.delete('cf-connecting-ip');
  headers.set('CF-Connecting-IP', clientIp(req, o.trustProxy));
  const method = req.method ?? 'GET';
  const init: RequestInit & { duplex?: 'half' } = { method, headers, signal };
  if (!NO_BODY.has(method)) {
    init.body = Readable.toWeb(req) as ReadableStream<Uint8Array>;
    init.duplex = 'half';
  }
  return new Request(requestUrl(req, o), init);
}

export function createServer(o: ServerOptions): http.Server {
  const env = { ...o.vars, CLOUDNOTES_KV: o.kv, ASSETS: o.assets, AI: o.ai } as unknown as Env;

  const server = http.createServer(async (req, res) => {
    const aborted = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) aborted.abort();
    });
    try {
      if (req.url === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('ok');
        return;
      }
      const response = await worker.fetch(toRequest(req, o, aborted.signal), env);
      const headers: Record<string, string | string[]> = {};
      response.headers.forEach((v, k) => {
        if (k !== 'set-cookie') headers[k] = v;
      });
      const cookies = response.headers.getSetCookie();
      if (cookies.length) headers['set-cookie'] = cookies;
      res.writeHead(response.status, headers);
      if (!response.body || req.method === 'HEAD') {
        res.end();
        return;
      }
      Readable.fromWeb(response.body as never).on('error', () => res.destroy()).pipe(res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal error.' }));
    }
  });
  // big uploads and slow phones: no overall request deadline (the proxy and the app have their own limits)
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 65_000;
  return server;
}
