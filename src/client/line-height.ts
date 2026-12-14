/**
 * Exact line spacing (any number, like 1.12) without inline styles, which the page's security policy blocks.
 * Each value seen gets one CSS rule in a script-made style sheet that matches [data-lh="value"].
 * Nothing in the editor's DOM is touched, so ProseMirror does not notice anything.
 */
const seen = new Set<string>();
let sheet: CSSStyleSheet | null = null;

function addRule(key: string, rule: string): void {
  if (seen.has(key)) return;
  seen.add(key);
  try {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
    sheet.insertRule(rule, sheet.cssRules.length);
  } catch {
    // very old browsers: the value is still saved in the note, it just is not shown
  }
}

export function ensureLineHeight(value: string | number): void {
  const v = String(value);
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return;
  addRule(`lh${v}`, `.ProseMirror [data-lh="${v}"], #print-root [data-lh="${v}"] { line-height: ${v}; }`);
}

/** Sizes in pixels that are not in the style sheet already (older notes may have any size from 10 to 48). */
export function ensureFontSize(value: string | number): void {
  const v = String(value);
  if (!/^\d{1,3}$/.test(v)) return;
  addRule(`fs${v}`, `.ProseMirror [data-fs="${v}"], #print-root [data-fs="${v}"] { font-size: ${v}px; }`);
}
