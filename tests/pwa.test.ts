import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';

/** Width and height of a PNG file. */
function pngSize(file: string): [number, number] {
  const d = readFileSync(file);
  return [d.readUInt32BE(16), d.readUInt32BE(20)];
}

test('the web app manifest is complete and its icons exist at the sizes it claims', () => {
  const m = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
  assert.equal(m.name, 'CloudNotes');
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, '/');
  assert.equal(m.scope, '/');
  assert.match(m.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(m.background_color, /^#[0-9a-f]{6}$/i);
  const purposes = new Set(m.icons.map((i: { purpose: string }) => i.purpose));
  assert.ok(purposes.has('any') && purposes.has('maskable'), 'a normal and a maskable icon');
  for (const i of m.icons as { src: string; sizes: string }[]) {
    const file = `public${i.src}`;
    assert.ok(existsSync(file), `${file} exists`);
    const [w, h] = i.sizes.split('x').map(Number);
    assert.deepEqual(pngSize(file), [w, h], `${file} is ${i.sizes}`);
  }
  assert.ok(m.icons.some((i: { sizes: string }) => i.sizes === '192x192') && m.icons.some((i: { sizes: string }) => i.sizes === '512x512'), 'the 192 and 512 icons an install needs');
});

test('the page links the manifest and sets a theme colour', () => {
  const html = readFileSync('index.html', 'utf8');
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /<meta name="theme-color" content="#[0-9a-f]{6}"/i);
  assert.match(html, /viewport-fit=cover/);
});
