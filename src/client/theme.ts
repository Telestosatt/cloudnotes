

// ---------------------------------------------------------------------------
// Themes (Obsidian Slate / Midnight Glass / Daylight Paper). Saved in this browser only.
// ---------------------------------------------------------------------------
export const THEMES = [
  { id: 'obsidian', label: 'Obsidian Slate' },
  { id: 'midnight', label: 'Midnight Glass' },
  { id: 'daylight', label: 'Daylight Paper' },
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];

export function initialTheme(): ThemeId {
  try {
    const saved = localStorage.getItem('cn-theme');
    if (THEMES.some((t) => t.id === saved)) return saved as ThemeId;
  } catch {
    /* storage unavailable */
  }
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'daylight' : 'obsidian';
}

export function applyTheme(theme: ThemeId) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem('cn-theme', theme);
  } catch {
    /* ignore */
  }
}
applyTheme(initialTheme()); // before first paint, so there is no flash of the wrong theme
