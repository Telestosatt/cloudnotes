/* Manual check in a REAL Chromium (Playwright): types with real key events and takes screenshots.
   Run: node scripts/run-browser-check.mjs   (needs `npm run build` first). Not part of `npm test`. */
import http from 'node:http';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Fake } from './fake-api';
import { sanitizeSettings } from '../src/shared/settings';
import { BASE_CSP, pageCsp, withEmbedMeta } from '../src/shared/page-security';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { chromium } = createRequire(import.meta.url)('playwright') as any;
const dist = path.resolve('dist');
const shots = path.resolve(process.env.SHOTS ?? '.shots');
mkdirSync(shots, { recursive: true });
const fake = new Fake();
fake.seed(
  'Legacy note',
  '# Project plan\n\nSome **bold**, *italic*, <u>underlined</u>, ~~gone~~ and <mark>marked</mark> text.\n\n<span style="font-family:Georgia, \'Times New Roman\', serif;font-size:24px">Big serif line</span>\n\n* one\n* two\n\n- [ ] milk\n- [x] eggs\n\n| Item | Qty |\n| :--- | ---: |\n| Pens | 3 |\n\n> [!TIP] Remember\n> Save often.\n\nSee >>>NT-1002 for travel.',
);
fake.seed('Travel plan', 'Packing list <a id="BM-1500" data-bm-label="Packing"></a>');
fake.seed('Meeting notes', 'Agenda');
fake.seed('Reference sheet', 'Handy facts', { folder: 'Projects/Alpha', starred: true });
fake.trashFolder('Archive/Old ideas', ['Idea one', 'Idea two']);
{
  const id = fake.seed('Deleted draft', '# Deleted draft\n\nSome **words** that were thrown away.');
  fake.trashedNotes.set(id, { note: fake.notes.get(id)!, trashed: fake.stamp(), origin: '' });
  fake.notes.delete(id);
}
fake.seed('Pic note', '![Shot](media/shot.png)'); // last, so the IDs above stay as they are

const mime: Record<string, string> = { '.webmanifest': 'application/manifest+json', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
let swBuild = ''; // a test can pretend a new version of the app was built
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/sw.js' && swBuild) {
    res.setHeader('Content-Type', 'text/javascript');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(readFileSync(path.join(dist, 'sw.js'), 'utf8').replace(/const BUILD = '[^']*'/, `const BUILD = '${swBuild}'`));
    return;
  }
  let file = path.join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!file.startsWith(dist) || !existsSync(file)) file = path.join(dist, 'index.html');
  // the same security rules as the live site, so inline styles are blocked here too: the fixed ones (public/_headers)
  // for files, and for the page the Worker's own rules with the sites allowed for embeds (as for a signed-in browser)
  res.setHeader('Content-Type', mime[path.extname(file)] ?? 'application/octet-stream');
  if (file.endsWith('index.html')) {
    const sites = fake.settings ? sanitizeSettings(fake.settings).embedSites : [];
    res.setHeader('Content-Security-Policy', pageCsp(sites));
    res.end(withEmbedMeta(readFileSync(file, 'utf8'), sites));
  } else {
    res.setHeader('Content-Security-Policy', BASE_CSP);
    res.end(readFileSync(file));
  }
});
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as { port: number }).port;

const browser = await chromium.launch();
// The first-run tour is for new browsers; every page here counts as one that has seen it (the tour has its own check below).
const tourSeenInit = () => { try { localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); } catch { /* a blank or sandboxed frame has no storage */ } };
const newPageRaw = browser.newPage.bind(browser);
browser.newPage = (async (...a: Parameters<typeof newPageRaw>) => {
  const p = await newPageRaw(...a);
  await p.addInitScript(tourSeenInit);
  return p;
}) as typeof browser.newPage;
const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.route('**/api/**', async (route) => {
  const r = route.request();
  const res = await fake.fetch(r.url(), { method: r.method(), body: r.postData() ?? undefined });
  await route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
});

const pill = async () => ((await page.locator('.save-pill').textContent()) ?? '').trim();
// Enter in a typed-value box: press it, and if the page was still busy and missed it, press it again
async function pressEnterUntil(selector: string) {
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Enter');
    try {
      await page.waitForSelector(selector, { timeout: 1500 });
      return;
    } catch {
      /* try again */
    }
  }
  await page.waitForSelector(selector, { timeout: 3000 });
}
const body = () => fake.notes.get('NT-1001')!.body;
const ok = (m: string) => console.log('  ✓', m);

const THEME_IDS = ['obsidian', 'midnight', 'daylight'] as const;
// Transcribe: the button on a voice note, the language question, progress, the Transcript section and its buttons, in all themes, desktop and phone
{
  const { encodeWav, RATE } = await import('../src/client/transcribe-audio');
  const wave = new Float32Array(RATE * 140); // 140 s of a soft tone with two quiet gaps: three pieces
  for (let i = 0; i < wave.length; i++) wave[i] = 0.2 * Math.sin(i / 25);
  for (const g of [48.2, 97.5]) wave.fill(0, Math.round(g * RATE), Math.round((g + 0.3) * RATE));
  const VOICE = 'voice-20261207-101500-ab12.wav';
  fake.audioFiles.set(VOICE, encodeWav(wave));
  const id = fake.seed('Voice demo', `Before the recording.\n\n![Team call](media/${VOICE})\n\nAfter the recording.`);
  fake.media.set(`${id}/${VOICE}`, fake.audioFiles.get(VOICE)!.length);

  const run = async (theme: (typeof THEME_IDS)[number], width: number, height: number) => {
    const phone = width < 700;
    const tag = `${theme}-${phone ? 'phone' : 'desktop'}`;
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, permissions: ['clipboard-read', 'clipboard-write'], ...(phone ? { hasTouch: true, isMobile: true } : {}) });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(String(e)));
    pg.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    await pg.addInitScript((t) => { try { localStorage.setItem('cn-theme', t); localStorage.setItem('cn-tour', '1'); localStorage.setItem('cn-no-sw', '1'); localStorage.removeItem('cn-transcripts-ready'); } catch { /* storage unavailable */ } }, theme);
    await pg.route('**/api/**', async (route) => {
      const r = route.request();
      const body = r.method() === 'POST' && /\/api\/transcribe/.test(r.url()) ? undefined : (r.postData() ?? undefined);
      const res = await fake.fetch(r.url(), { method: r.method(), body });
      await route.fulfill({ status: res.status, contentType: res.headers.get('Content-Type') ?? 'application/json', body: Buffer.from(await res.arrayBuffer()) });
    });
    fake.transcribed.length = 0;
    fake.transcribeHold = null;
    fake.transcribeError = null;
    // restore the note without a transcript for every run
    const note = fake.notes.get(id)!;
    note.body = `Before the recording.\n\n![Team call](media/${VOICE})\n\nAfter the recording.`;
    await pg.goto(`http://localhost:${port}/`);
    await pg.waitForSelector('.tree-name');
    await pg.locator('button.card-note', { hasText: 'Voice demo' }).first().click();
    await pg.waitForSelector('.rt-audio');
    const edit = pg.locator('button.mode-btn[data-mode="display"]');
    if (await edit.count()) await edit.click();
    const overflow = async (what: string) => {
      const o = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      assert.ok(o.sw <= o.iw + 1, `${tag} ${what}: no sideways scroll (${o.sw} > ${o.iw})`);
    };

    // 1) the button sits in the player's control row
    await pg.waitForSelector('.rt-audio .plyr .cn-tr-btn:not([hidden])', { timeout: 8000 });
    const inRow = await pg.evaluate(() => {
      const b = document.querySelector('.rt-audio .cn-tr-btn') as HTMLElement;
      const speed = document.querySelector('.rt-audio .cn-speed-btn') as HTMLElement;
      const bar = document.querySelector('.rt-audio') as HTMLElement;
      const r = b.getBoundingClientRect();
      const br = bar.getBoundingClientRect();
      return { inPlyr: !!b.closest('.plyr__controls'), afterSpeed: b.previousElementSibling === speed, left: r.left, right: r.right, bl: br.left, brr: br.right, label: getComputedStyle(b.querySelector('.cn-tr-label')!).display, h: r.height };
    });
    assert.ok(inRow.inPlyr && inRow.afterSpeed, `${tag}: the button is in the control row, right after the speed button`);
    assert.ok(inRow.left >= inRow.bl - 1 && inRow.right <= inRow.brr + 1, `${tag}: the button is inside the player (${JSON.stringify(inRow)})`);
    assert.equal(inRow.label === 'none', phone, `${tag}: label ${phone ? 'hidden on a phone' : 'shown on a desktop'}`);
    if (phone) assert.ok(inRow.h >= 36, `${tag}: a touch-sized button (${inRow.h})`);
    await overflow('player');
    await pg.locator('.rt-audio').screenshot({ path: `${shots}/transcribe-1-player-${tag}.png` });

    // 2) the language question (asked every time), with the length of this recording
    await pg.locator('.rt-audio .cn-tr-btn').click();
    const dlg = pg.locator('.tr-dialog');
    await dlg.waitFor();
    const dtxt = (await dlg.textContent()) ?? '';
    assert.match(dtxt, /Language spoken in the recording/);
    assert.match(dtxt, /Cloudflare/);
    assert.match(dtxt, /About \d+ min of audio/);
    const opts = await dlg.locator('option').allTextContents();
    assert.equal(opts[0], 'Auto-detect');
    assert.ok(opts.includes('Hindi') && opts.includes('English'));
    const dbox = await dlg.boundingBox();
    assert.ok(dbox && dbox.x >= 0 && dbox.x + dbox.width <= width && dbox.y >= 0 && dbox.y + dbox.height <= height, `${tag}: the question fits on screen (${JSON.stringify(dbox)})`);
    await pg.screenshot({ path: `${shots}/transcribe-2-question-${tag}.png` });
    await dlg.locator('select').selectOption('hi');
    // hold the answers back so the progress can be seen
    let release!: () => void;
    fake.transcribeHold = new Promise<void>((r) => (release = r));
    await dlg.locator('button.primary').click();
    await pg.waitForSelector('.rt-tr-status[data-status="running"]');
    await pg.waitForFunction(() => /part 1 of 3/.test(document.querySelector('.rt-tr-status')?.textContent ?? ''), null, { timeout: 15000 });
    assert.equal(await pg.locator('.rt-audio .cn-tr-btn').isHidden(), true, `${tag}: no second Transcribe while one runs`);
    await overflow('progress');
    await pg.locator('.rt-audio').screenshot({ path: `${shots}/transcribe-3-working-${tag}.png` });

    // 3) removing the voice note now asks first; Cancel keeps it
    let asked = '';
    pg.once('dialog', async (d) => { asked = d.message(); await d.dismiss(); });
    await pg.locator('.rt-audio-remove').click();
    await pg.waitForTimeout(150);
    assert.match(asked, /being transcribed/, `${tag}: asked before removing`);
    assert.equal(await pg.locator('.rt-audio').count(), 1, `${tag}: Cancel kept the voice note`);

    // 4) finished: the text appears under the voice note, scrolled into view and lit up
    release();
    await pg.waitForSelector('.rt-section.is-transcript', { timeout: 15000 });
    assert.deepEqual(fake.transcribed, ['hi', 'hi', 'hi']);
    const sec = pg.locator('.rt-section.is-transcript');
    assert.equal(await sec.locator('.rt-section-title').inputValue(), `Transcript – ${VOICE}`);
    assert.equal(await sec.locator('.rt-section-meta').textContent(), '3 paragraphs');
    assert.equal(await sec.locator('.rt-section-body > p').count() >= 3, true);
    const order = await pg.evaluate(() => {
      const a = document.querySelector('.rt-audio')!.getBoundingClientRect().top;
      const s = document.querySelector('.rt-section.is-transcript')!.getBoundingClientRect().top;
      return { a, s };
    });
    assert.ok(order.s > order.a, `${tag}: the transcript is below the voice note`);
    assert.match((await pg.locator('.ws-notice').textContent()) ?? '', /Transcript added/);
    assert.equal(await pg.locator('.rt-tr-status').isHidden(), true);
    await pg.waitForTimeout(250);
    await overflow('transcript');
    await pg.screenshot({ path: `${shots}/transcribe-4-done-${tag}.png` });
    await pg.waitForTimeout(2300);

    // 5) the header: Copy, Transcribe again, Remove (no Ungroup), all inside the screen
    const head = await pg.evaluate(() => {
      const h = document.querySelector('.rt-section.is-transcript > .rt-section-head') as HTMLElement;
      const hr = h.getBoundingClientRect();
      const vis = (sel: string) => {
        const e = h.querySelector(sel) as HTMLElement | null;
        if (!e) return null;
        const r = e.getBoundingClientRect();
        return { shown: getComputedStyle(e).display !== 'none' && !e.hidden, l: r.left, r: r.right, w: r.width, h: r.height };
      };
      return { l: hr.left, r: hr.right, copy: vis('.rt-tr-copy'), again: vis('.rt-tr-again'), remove: vis('.rt-tr-remove'), ungroup: vis('.rt-section-ungroup'), againText: (h.querySelector('.rt-tr-again') as HTMLElement).innerText };
    });
    for (const k of ['copy', 'again', 'remove'] as const) {
      const b = head[k]!;
      assert.ok(b.shown, `${tag}: ${k} is shown`);
      assert.ok(b.l >= head.l - 1 && b.r <= head.r + 1, `${tag}: ${k} is inside the header (${JSON.stringify([b, head.l, head.r])})`);
      if (phone) assert.ok(b.h >= 30, `${tag}: ${k} is touch-sized (${b.h})`);
    }
    assert.equal(head.ungroup?.shown, false, `${tag}: no Ungroup`);
    assert.equal(head.againText.trim(), phone ? 'Again' : 'Transcribe again');
    await sec.locator('.rt-section-head').screenshot({ path: `${shots}/transcribe-5-header-${tag}.png` });

    // 6) Copy puts the paragraphs on the clipboard
    await sec.locator('.rt-tr-copy').click();
    await pg.waitForFunction(() => document.querySelector('.rt-section.is-transcript .rt-tr-copy')?.textContent === 'Copied', null, { timeout: 4000 });
    const clip = await pg.evaluate(() => navigator.clipboard.readText());
    assert.match(clip, /^Fake transcript 1\.\n\nFake transcript 2\.\n\nFake transcript 3\.$/, `${tag}: clipboard text`);

    // 7) it is part of the note: Save writes it, a reload shows it again
    await pg.keyboard.press('Control+s');
    await pg.waitForFunction(() => /Saved/.test(document.querySelector('.save-pill')?.textContent ?? ''), null, { timeout: 6000 });
    assert.match(fake.notes.get(id)!.body, new RegExp(`> \\[!TRANSCRIPT\\] Transcript – ${VOICE.replace('.', '\\.')}\\n> Fake transcript 1\\.\\n>\\n> Fake transcript 2\\.`));
    await pg.reload();
    await pg.waitForSelector('.tree-name');
    await pg.locator('button.card-note', { hasText: 'Voice demo' }).first().click();
    await pg.waitForSelector('.rt-section.is-transcript');

    // 8) Display mode: Copy stays, the editing buttons and the Transcribe button go
    const toDisplay = pg.locator('button.mode-btn[data-mode="edit"]');
    if (await toDisplay.count()) await toDisplay.click();
    const display = await pg.evaluate(() => {
      const vis = (sel: string) => {
        const e = document.querySelector(sel) as HTMLElement | null;
        return !!e && getComputedStyle(e).display !== 'none' && !e.hidden && e.getBoundingClientRect().width > 0;
      };
      return { copy: vis('.rt-tr-copy'), again: vis('.rt-tr-again'), remove: vis('.rt-tr-remove'), trBtn: vis('.cn-tr-btn') };
    });
    assert.deepEqual(display, { copy: true, again: false, remove: false, trBtn: false }, `${tag}: Display mode buttons`);
    await pg.screenshot({ path: `${shots}/transcribe-6-display-${tag}.png` });
    if (!phone) {
      // Remove asks first, and takes the whole transcript out
      const back = pg.locator('button.mode-btn[data-mode="display"]');
      if (await back.count()) await back.click();
      pg.once('dialog', (d) => void d.accept());
      await pg.locator('.rt-section.is-transcript .rt-tr-remove').click();
      await pg.waitForFunction(() => document.querySelectorAll('.rt-section.is-transcript').length === 0);
    }
    await ctx.close();
  };
  for (const theme of THEME_IDS) await run(theme, 1200, 760);
  await run('obsidian', 390, 800);
  await run('daylight', 390, 800);
  ok('Transcribe: button in the player row, question every time, progress, delete asks first, Transcript section + Copy / Again / Remove, Display mode, saved and reloaded - 3 themes, desktop and phone');
}
await browser.close();
server.close();
