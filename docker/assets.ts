/**
 * Serves the built web app (the `dist` folder) the way Cloudflare's static assets do for this app:
 * a file that exists is sent with the rules of `_headers`; a page address that is not a file (a browser navigating) gets
 * index.html; everything else that is missing is a plain 404. Only GET and HEAD are answered.
 */
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
};

interface HeaderRule {
  test: RegExp;
  headers: [string, string][];
}

/** `_headers`: a path pattern on its own line, then indented `Name: value` lines. `*` matches anything, `:name` one path part. */
export function parseHeaders(text: string): HeaderRule[] {
  const rules: HeaderRule[] = [];
  let current: HeaderRule | null = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      const pattern = raw.trim();
      const source = pattern
        .split('*')
        .map((part) => part.split(/(:[A-Za-z_]\w*)/).map((p, i) => (i % 2 ? '[^/]+' : p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join(''))
        .join('.*');
      current = { test: new RegExp(`^${source}$`), headers: [] };
      rules.push(current);
    } else if (current) {
      const i = raw.indexOf(':');
      if (i > 0) current.headers.push([raw.slice(0, i).trim(), raw.slice(i + 1).trim()]);
    }
  }
  return rules;
}

function applyRules(rules: HeaderRule[], pathname: string, headers: Headers) {
  for (const r of rules) {
    if (!r.test.test(pathname)) continue;
    for (const [k, v] of r.headers) headers.append(k, v); // the same name from two rules is joined, as on Cloudflare
  }
}

export interface Assets {
  fetch(request: Request): Promise<Response>;
}

export async function createAssets(root: string): Promise<Assets> {
  const base = path.resolve(root);
  let rules: HeaderRule[] = [];
  try {
    rules = parseHeaders(await readFile(path.join(base, '_headers'), 'utf8'));
  } catch {
    /* no _headers file: no extra rules */
  }

  /** The file for a URL path, or null. Never leaves `base`, and never hands out the files that only configure the server. */
  async function locate(pathname: string): Promise<{ file: string; size: number; mtimeMs: number } | null> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return null;
    }
    if (decoded.includes('\0') || decoded.includes('\\')) return null;
    const parts = decoded.split('/').filter((p) => p !== '');
    if (parts.some((p) => p === '..' || p === '.' || p.startsWith('.') || p === '_headers' || p === '_redirects')) return null;
    let file = path.join(base, ...parts);
    if (file !== base && !file.startsWith(base + path.sep)) return null;
    try {
      let s = await stat(file);
      if (s.isDirectory()) {
        file = path.join(file, 'index.html');
        s = await stat(file);
      }
      return s.isFile() ? { file, size: s.size, mtimeMs: s.mtimeMs } : null;
    } catch {
      return null;
    }
  }

  function send(request: Request, pathname: string, found: { file: string; size: number; mtimeMs: number }, status = 200): Response {
    const headers = new Headers();
    headers.set('Content-Type', TYPES[path.extname(found.file).toLowerCase()] ?? 'application/octet-stream');
    headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
    const etag = `"${createHash('sha1').update(`${found.size}:${found.mtimeMs}:${path.basename(found.file)}`).digest('hex').slice(0, 16)}"`;
    headers.set('ETag', etag);
    applyRules(rules, pathname, headers);
    const inm = request.headers.get('If-None-Match');
    if (status === 200 && inm && inm.split(',').some((t) => t.trim() === etag || t.trim() === `W/${etag}`)) return new Response(null, { status: 304, headers });
    headers.set('Content-Length', String(found.size));
    if (request.method === 'HEAD') return new Response(null, { status, headers });
    return new Response(Readable.toWeb(createReadStream(found.file)) as ReadableStream<Uint8Array>, { status, headers });
  }

  function notFound(pathname: string): Response {
    const headers = new Headers({ 'Content-Type': 'text/plain' });
    applyRules(rules, pathname, headers);
    return new Response('Not found', { status: 404, headers });
  }

  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
      const found = await locate(url.pathname);
      if (found) return send(request, url.pathname, found);
      // a browser opening an address of the app (not a file): the app's page, which works out the rest in the browser
      const navigating = request.headers.get('Sec-Fetch-Mode') === 'navigate' || (!request.headers.get('Sec-Fetch-Mode') && (request.headers.get('Accept') ?? '').includes('text/html'));
      if (navigating) {
        const index = await locate('/index.html');
        if (index) return send(request, url.pathname, index);
      }
      return notFound(url.pathname);
    },
  };
}
