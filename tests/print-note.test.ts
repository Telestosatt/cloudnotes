/* The print page (PDF): a picture caption keeps every style set in the caption bar (bold, italic, underline, strike, alignment). */
import './dom-setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrintPage, type PrintInput } from '../src/client/print-note';

const input = (html: string, captionAlign?: 'left' | 'center' | 'right'): PrintInput => ({
  html, title: 'T', id: '1', path: 'Notes', created: '', updated: '', mediaSrc: (f) => `media/${f}`,
  show: { id: false, path: false, created: false, updated: false, exported: false }, fileId: false, pageNumbers: false, captionAlign,
});
const pic = (cap?: string) =>
  `<p><span data-picture-file="" data-file="a.png" data-caption="Hello"${cap ? ` data-cap="${cap}"` : ''}></span></p>`;
const capOf = (html: string, align?: 'left' | 'center' | 'right') => {
  const root = document.createElement('div');
  buildPrintPage(root, input(html, align));
  return root.querySelector<HTMLElement>('.pr-pic-cap')!;
};

test('a caption keeps bold, italic, underline, strike and alignment in the PDF', () => {
  const s = capOf(pic('right,bold,italic,underline,strike')).style;
  assert.equal(s.textAlign, 'right');
  assert.equal(s.fontWeight, '700');
  assert.equal(s.fontStyle, 'italic');
  assert.match(s.textDecoration, /underline/);
  assert.match(s.textDecoration, /line-through/);
});

test('italic alone, and a caption with no style of its own', () => {
  assert.equal(capOf(pic('italic')).style.fontStyle, 'italic');
  const plain = capOf(pic(), 'left').style;
  assert.equal(plain.fontStyle, '');
  assert.equal(plain.textAlign, 'left');
});

test('a video embed is a plain line with a link to the normal video page (not the bare player, not a figure)', () => {
  const root = document.createElement('div');
  const embed = (src: string, cap: string) => `<figure data-embed="" data-src="${src}" data-height="600" data-width="full" data-caption="${cap}"><a href="${src}">▶ ${cap}</a></figure>`;
  buildPrintPage(root, input(`<p>before</p>${embed('https://www.youtube.com/embed/kWLt9hJJmlM', 'A test youtube video')}${embed('http://evil.example/x', 'bad')}<p>after</p>`));
  assert.equal(root.querySelectorAll('figure[data-embed]').length, 0, 'no figure is left (the browser would indent it)');
  const links = root.querySelectorAll<HTMLAnchorElement>('p.pr-embed a');
  assert.equal(links.length, 1, 'the non-https one is dropped');
  assert.equal(links[0]!.getAttribute('href'), 'https://www.youtube.com/watch?v=kWLt9hJJmlM');
  assert.equal(links[0]!.textContent, '▶ A test youtube video');
});

test('a video embed with no caption shows the site name', () => {
  const root = document.createElement('div');
  buildPrintPage(root, input('<figure data-embed="" data-src="https://player.vimeo.com/video/123456?h=abcdef" data-caption=""><a href="x">▶</a></figure>'));
  const a = root.querySelector<HTMLAnchorElement>('p.pr-embed a')!;
  assert.equal(a.getAttribute('href'), 'https://vimeo.com/123456/abcdef');
  assert.equal(a.textContent, '▶ player.vimeo.com');
});
