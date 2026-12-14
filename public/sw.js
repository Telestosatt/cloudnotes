/* CloudNotes service worker: keeps the app itself (its page, scripts, styles and icons) so it opens without a connection.
   It never touches /api/*: notes, settings and sign-in always go to the network (the app keeps its own copy of opened notes).
   BUILD is filled in when the app is built, so every new version is a new worker; the page then offers a Reload. */
const BUILD = '__BUILD_ID__';
const SHELL = `cn-shell-${BUILD}`;
const FILES = `cn-files-${BUILD}`;
const KEEP = [SHELL, FILES];

/* The page is the same for everyone except the list of sites allowed for embeds (in its security rules and one tag).
   The kept copy has neither: it is only used when there is no connection, and the browser has the fixed rules then. */
const FIXED_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
async function plainPage(res) {
  const html = (await res.text()).replace(/<meta name="cn-embed-sites"[^>]*>\s*/g, '');
  const headers = new Headers(res.headers);
  headers.set('Content-Security-Policy', FIXED_CSP);
  headers.delete('Content-Length');
  return new Response(html, { status: 200, headers });
}

async function keepPage(res) {
  try {
    if (res.ok && (res.headers.get('Content-Type') || '').includes('text/html')) {
      const cache = await caches.open(SHELL);
      await cache.put('/', await plainPage(res.clone()));
    }
  } catch (e) {
    /* the copy is a bonus */
  }
}

self.addEventListener('install', (event) => {
  // The new version waits (it does not replace the one in use) until the person presses Reload in the app.
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      try {
        const res = await fetch('/', { cache: 'reload' });
        if (res.ok) await cache.put('/', await plainPage(res));
      } catch (e) {
        /* offline while installing: the page is kept on the first visit that works */
      }
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith('cn-') && !KEEP.includes(k)) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return; // always the network

  // The page: the network first (so a new version and the sign-in state are always current); the kept copy when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          event.waitUntil(keepPage(res.clone()));
          return res;
        } catch (e) {
          const cached = await (await caches.open(SHELL)).match('/');
          if (cached) return cached;
          return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CloudNotes</title><body style="font:16px system-ui;padding:2rem;background:#0e1015;color:#e7eaf0"><h1>You are offline</h1><p>CloudNotes has not been opened on this device yet, so there is nothing to show without a connection. Connect and try again.</p>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        }
      })(),
    );
    return;
  }

  // Scripts, styles, pictures: the built files have a new name whenever they change, so a kept one is always right.
  if (url.pathname.startsWith('/assets/') || /\.(png|svg|ico|webmanifest|woff2?)$/.test(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(FILES);
        const hit = await cache.match(req);
        const hashed = url.pathname.startsWith('/assets/');
        if (hit && hashed) return hit;
        try {
          const res = await fetch(req);
          if (res.ok) await cache.put(req, res.clone());
          return res;
        } catch (e) {
          if (hit) return hit;
          throw e;
        }
      })(),
    );
  }
});
