/**
 * Word-level difference between two texts, for the "Changes" view of the AI preview. Words, punctuation marks and spaces are the
 * pieces; any run of white space counts as the same space, so only real wording changes show. Equal pieces come from the new text.
 */
export type DiffKind = 'same' | 'del' | 'ins';
export interface DiffPart {
  kind: DiffKind;
  text: string;
}
export interface TextDiff {
  parts: DiffPart[];
  /** How many separate places changed. */
  changes: number;
}

/** Largest table the comparison may fill (pieces left after the common start and end are cut off, one side times the other). */
export const DIFF_MAX_CELLS = 6_000_000;

const PIECE = /\s+|[\p{L}\p{N}_'’]+|[^\s\p{L}\p{N}_]/gu;
const pieces = (s: string): string[] => s.match(PIECE) ?? [];
const key = (p: string) => (/^\s/.test(p) ? ' ' : p);

/** The difference from `before` to `after`; null when the texts are too long to compare quickly. */
export function wordDiff(before: string, after: string): TextDiff | null {
  const a = pieces(before);
  const b = pieces(after);
  let lo = 0;
  while (lo < a.length && lo < b.length && key(a[lo]) === key(b[lo])) lo++;
  let ea = a.length;
  let eb = b.length;
  while (ea > lo && eb > lo && key(a[ea - 1]) === key(b[eb - 1])) {
    ea--;
    eb--;
  }
  const n = ea - lo;
  const m = eb - lo;
  if (n * m > DIFF_MAX_CELLS) return null;
  const parts: DiffPart[] = [];
  const add = (kind: DiffKind, text: string) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  add('same', b.slice(0, lo).join(''));
  if (n === 0 || m === 0) {
    add('del', a.slice(lo, ea).join(''));
    add('ins', b.slice(lo, eb).join(''));
  } else {
    // table[i][j]: length of the longest common run of a[lo+i..] and b[lo+j..]
    const w = m + 1;
    const t = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        t[i * w + j] = key(a[lo + i]) === key(b[lo + j]) ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    let dels = '';
    let inss = '';
    const flush = () => {
      add('del', dels);
      add('ins', inss);
      dels = '';
      inss = '';
    };
    while (i < n && j < m) {
      if (key(a[lo + i]) === key(b[lo + j])) {
        flush();
        add('same', b[lo + j]);
        i++;
        j++;
      } else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) dels += a[lo + i++];
      else inss += b[lo + j++];
    }
    while (i < n) dels += a[lo + i++];
    while (j < m) inss += b[lo + j++];
    flush();
  }
  add('same', b.slice(eb).join(''));
  // a change that is only white space is not a change worth showing
  const shown = parts.map((p) => (p.kind !== 'same' && !p.text.trim() ? { kind: 'same' as const, text: p.kind === 'ins' ? p.text : '' } : p));
  const merged: DiffPart[] = [];
  for (const p of shown) {
    if (!p.text) continue;
    const last = merged[merged.length - 1];
    if (last && last.kind === p.kind) last.text += p.text;
    else merged.push({ ...p });
  }
  let changes = 0;
  for (let k = 0; k < merged.length; k++) if (merged[k].kind !== 'same' && (k === 0 || merged[k - 1].kind === 'same')) changes++;
  return { parts: merged, changes };
}
