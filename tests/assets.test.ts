/** index.html must only point at icon files that really exist in public/ (a broken tab icon is easy to miss). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

test('every icon linked from index.html exists in public/', () => {
  const html = readFileSync('index.html', 'utf8');
  const hrefs = [...html.matchAll(/<link[^>]+rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(hrefs.length >= 2, 'expected the tab icons to be linked');
  for (const h of hrefs) assert.ok(!h.startsWith('data:') && existsSync('public' + h), `missing public${h}`);
});

test('the header logo and the phone / PWA icons exist', () => {
  for (const f of ['logo.png', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png']) assert.ok(existsSync('public/' + f), `missing public/${f}`);
});
