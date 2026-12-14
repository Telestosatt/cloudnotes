/**
 * Starting points offered on a new, empty note. Plain Markdown, so any other reader shows them fine.
 * The list is yours to manage in Settings > Templates; these are only what you start with.
 */
export interface NoteTemplate {
  /** Stable key; never shown. */
  id: string;
  /** The name on the chip. */
  label: string;
  /** The note title. "{date}" becomes today's date; empty leaves the title empty. */
  title: string;
  body: string;
}

export const MAX_TEMPLATES = 20;
export const MAX_TEMPLATE_BODY = 20000;

/** "2026-12-05": the day a template is made for (the local date). */
export const dayText = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The title a template gives a note today: "{date}" filled in, and no slashes (they cannot be in a title). */
export const templateTitle = (t: Pick<NoteTemplate, 'title'>, day = dayText()) => t.title.replace(/\{date\}/gi, day).replace(/[\\/]/g, '-').trim();

export const DEFAULT_TEMPLATES: readonly NoteTemplate[] = [
  { id: 'meeting', label: 'Meeting', title: 'Meeting {date}', body: '## Attendees\n\n\n## Agenda\n\n\n## Notes\n\n\n## Decisions\n\n\n## Action items\n\n- [ ] \n' },
  { id: 'daily', label: 'Daily note', title: 'Daily note {date}', body: '## Plan for today\n\n- [ ] \n\n## Notes\n\n\n## Done\n\n' },
  { id: 'checklist', label: 'Checklist', title: 'Checklist', body: '- [ ] \n- [ ] \n- [ ] \n' },
];

/** Keeps only well-formed templates (at most MAX_TEMPLATES, unique ids). Anything else is dropped; a non-list gives the defaults. */
export function sanitizeTemplates(raw: unknown): NoteTemplate[] {
  if (!Array.isArray(raw)) return DEFAULT_TEMPLATES.map((t) => ({ ...t }));
  const out: NoteTemplate[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const label = typeof o.label === 'string' ? o.label.trim().slice(0, 40) : '';
    const id = typeof o.id === 'string' ? o.id.slice(0, 40) : '';
    if (!label || !id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label,
      title: typeof o.title === 'string' ? o.title.slice(0, 120) : '',
      body: typeof o.body === 'string' ? o.body.slice(0, MAX_TEMPLATE_BODY) : '',
    });
    if (out.length >= MAX_TEMPLATES) break;
  }
  return out;
}
