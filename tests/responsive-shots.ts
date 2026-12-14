/* Dev helper: screenshots of the main screens on phone / tablet sizes (and a few measurements). Run: node scripts/run-responsive-shots.mjs */
import http from 'node:http';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Fake } from './fake-api';
import { sanitizeSettings } from '../src/shared/settings';
import { BASE_CSP, pageCsp, withEmbedMeta } from '../src/shared/page-security';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { chromium, devices } = createRequire(import.meta.url)('playwright') as any;
const dist = path.resolve('dist');
const out = path.resolve(process.env.SHOTS ?? '.shots/r');
mkdirSync(out, { recursive: true });
const fake = new Fake();
fake.seed('Project plan', '# Project plan\n\nSome **bold**, *italic* text.\n\n- one\n- two\n\n| Item | Qty |\n| :--- | ---: |\n| Pens | 3 |\n\n> [!TIP] Remember\n> Save often.\n\nSee >>>NT-1002 for travel.', { folder: 'Folds' });
fake.seed('Travel plan', 'Packing list', { folder: 'Folds' });
fake.seed('Meeting notes', 'Agenda', { folder: 'Folds' });
fake.seed('Root note', 'Hello');
fake.seed('Deep', 'x', { folder: 'Projects/Alpha' });
const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  let file = path.join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!file.startsWith(dist) || !existsSync(file)) file = path.join(dist, 'index.html');
  res.setHeader('Content-Type', mime[path.extname(file)] ?? 'application/octet-stream');
  if (file.endsWith('index.html')) {
    res.setHeader('Content-Security-Policy', pageCsp(fake.settings ? sanitizeSettings(fake.settings).embedSites : []));
    res.end(withEmbedMeta(readFileSync(file, 'utf8'), []));
  } else {
    res.setHeader('Content-Security-Policy', BASE_CSP);
    res.end(readFileSync(file));
  }
});
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as { port: number }).port;
const browser = await chromium.launch();

const sizes: Record<string, { viewport: { width: number; height: number }; touch: boolean }> = {
  desk: { viewport: { width: 1200, height: 760 }, touch: false },
  'phone-p': { viewport: { width: 390, height: 844 }, touch: true },
  'phone-l': { viewport: { width: 844, height: 390 }, touch: true },
  'tablet-p': { viewport: { width: 820, height: 1180 }, touch: true },
  'tablet-l': { viewport: { width: 1180, height: 820 }, touch: true },
};
void devices;
const only = process.env.ONLY?.split(',');
for (const [name, d] of Object.entries(sizes)) {
  if (only && !only.includes(name)) continue;
  const ctx = await browser.newContext({ viewport: d.viewport, hasTouch: d.touch, isMobile: d.touch, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => { localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-theme', 'obsidian'); });
  const pg = await ctx.newPage();
  const errs: string[] = [];
  pg.on('pageerror', (e) => errs.push(String(e)));
  pg.on('console', (m: any) => m.type() === 'error' && errs.push('console: ' + m.text()));
  await pg.route('**/api/**', async (route: any) => {
    const r = route.request();
    const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
    await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
  });
  await pg.goto(`http://localhost:${port}/`);
  await pg.waitForSelector('.tree-name, .ws');
  await pg.waitForTimeout(500);
  const shot = async (n: string) => { await pg.waitForTimeout(250); await pg.screenshot({ path: `${out}/${name}-${n}.png` }); };
  const overflow = async (n: string) => {
    const o = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    if (o.sw > o.cw + 1) console.log(`  ! ${name} ${n}: page scrolls sideways (${o.sw} > ${o.cw})`);
  };
  await shot('1-start'); await overflow('start');
  await pg.locator('.tree-name', { hasText: /^Folds$/ }).first().click().catch(() => undefined);
  await pg.waitForTimeout(400);
  await shot('2-folder'); await overflow('folder');
  await pg.locator('button.card-note').first().click().catch(() => undefined);
  await pg.waitForSelector('.ProseMirror', { timeout: 5000 }).catch(() => undefined);
  await shot('3-note'); await overflow('note');
  await pg.keyboard.press('Control+Shift+L'); await pg.waitForTimeout(300); console.log(name, 'errs after edit', errs.length);
  await pg.locator('[data-testid="fmt-toggle"]').click().catch(() => undefined); await pg.waitForTimeout(300); console.log(name, 'errs after Aa', errs.length); await shot('3b-format');
  await pg.getByRole('button', { name: 'Link', exact: true }).click().catch(() => undefined);
  await shot('3c-linkpop'); await overflow('linkpop');
  await pg.keyboard.press('Escape');
  await pg.getByRole('button', { name: 'Bookmark', exact: true }).first().click().catch(() => undefined);
  await shot('3d-bookmarkpop'); await overflow('bookmarkpop');
  await pg.keyboard.press('Escape');
  await pg.getByRole('button', { name: /TOC/ }).click().catch(() => undefined);
  await shot('3f-tocpop'); await overflow('tocpop');
  await pg.getByRole('button', { name: /TOC/ }).click().catch(() => undefined);
  await pg.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await pg.keyboard.press('Control+k').catch(() => undefined);
  await pg.keyboard.type('new note'); await pg.keyboard.press('Enter');
  await shot('3e-newnote-dialog'); await overflow('newnote-dialog');
  await pg.keyboard.press('Escape');
  await pg.keyboard.press('Control+k').catch(() => undefined);
  await shot('4-palette'); await overflow('palette');
  await pg.keyboard.press('Escape');
  await pg.keyboard.press('Control+Shift+S');
  await shot('5-settings'); await overflow('settings');
  if (errs.length) console.log(`  ! ${name} errors: ${errs.join(' | ')}`);
  await ctx.close();
}
await browser.close();
server.close();
console.log('shots in', out);
