import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitHint } from '../src/client/tooltip';

test('hover hints: a trailing key combination becomes its own chip, other brackets stay in the text', () => {
  assert.deepEqual(splitHint('Bold (Ctrl+B)'), { text: 'Bold', keys: 'Ctrl+B' });
  assert.deepEqual(splitHint('Highlight (Ctrl+Shift+H)'), { text: 'Highlight', keys: 'Ctrl+Shift+H' });
  assert.deepEqual(splitHint('Close (Esc)'), { text: 'Close', keys: 'Esc' });
  assert.deepEqual(splitHint('Previous (←)'), { text: 'Previous', keys: '←' });
  assert.deepEqual(splitHint('Copy a link to this note (paste it into another note)'), { text: 'Copy a link to this note (paste it into another note)', keys: '' });
  assert.deepEqual(splitHint('Quick insert menu: type / anywhere'), { text: 'Quick insert menu: type / anywhere', keys: '' });
  assert.deepEqual(splitHint('(Ctrl+B)'), { text: '(Ctrl+B)', keys: '' });
});
