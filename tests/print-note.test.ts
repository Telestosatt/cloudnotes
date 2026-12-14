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
