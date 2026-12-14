// Highlight colours. In a note every colour is written <mark style="background:#rrggbbaa">text</mark>, which other readers show with
// the colour too (==text== is only read, as yellow, never written). The editor draws the colours
// from theme variables (--hl-<name>), so each theme can tune them.

export const HL_COLORS = ['maroon', 'brown', 'rose', 'green', 'yellow'] as const;
export type HlColor = (typeof HL_COLORS)[number];

/** The colour a fresh install uses. */
export const DEFAULT_HL: HlColor = 'maroon';

export const HL_LABELS: Record<HlColor, string> = {
  maroon: 'Maroon',
  brown: 'Brown',
  rose: 'Rose',
  green: 'Green',
  yellow: 'Yellow',
};

/** What is written in the note for each colour (half see-through, so it reads on any background). */
const HL_SAVED: Record<HlColor, string> = {
  maroon: '#be123c80',
  brown: '#b4530980',
  rose: '#fb718580',
  green: '#4ade8080',
  yellow: '#facc1580',
};

export const isHlColor = (v: unknown): v is HlColor => typeof v === 'string' && (HL_COLORS as readonly string[]).includes(v);

/** The opening tag for a colour. */
export function hlOpenTag(c: HlColor): string {
  return `<mark style="background:${HL_SAVED[c]}">`;
}

/** The colour of a `<mark style="...">` tag's style text; null when it is not one of ours. */
export function hlFromStyle(style: string): HlColor | null {
  const m = /^\s*background(?:-color)?\s*:\s*(#[0-9a-f]{8})\s*;?\s*$/i.exec(style);
  if (!m) return null;
  const hex = m[1]!.toLowerCase();
  for (const c of HL_COLORS) if (HL_SAVED[c] === hex) return c;
  return null;
}
