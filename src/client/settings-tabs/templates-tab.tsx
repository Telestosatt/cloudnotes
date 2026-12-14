import { useState } from 'react';
import { TemplateBodyEditor } from '../template-editor';
import { updateSettings, useSettings } from '../settings';
import { MAX_TEMPLATES, MAX_TEMPLATE_BODY, DEFAULT_TEMPLATES, type NoteTemplate } from '../../shared/note-templates';
import { SettingRow } from './common';

/** Settings > Templates: switch the chips on a new note on or off, and add, edit, reorder and delete the templates. */
export function TemplatesTab() {
  const s = useSettings();
  const [editing, setEditing] = useState<NoteTemplate | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = (list: NoteTemplate[]) => updateSettings({ templates: list });
  const move = (i: number, d: -1 | 1) => {
    const list = [...s.templates];
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j]!, list[i]!];
    save(list);
  };
  const commit = () => {
    if (!editing) return;
    const label = editing.label.trim();
    if (!label) return setErr('Give the template a name.');
    if (s.templates.some((t) => t.id !== editing.id && t.label.toLowerCase() === label.toLowerCase())) return setErr('Another template already has this name.');
    const next = { ...editing, label };
    save(isNew ? [...s.templates, next] : s.templates.map((t) => (t.id === next.id ? next : t)));
    setEditing(null);
    setErr(null);
  };
  /** A copy of a template opens in the editor (not saved until "Add template"), under a free name like "Meeting (copy)". */
  const duplicate = (t: NoteTemplate) => {
    const taken = new Set(s.templates.map((x) => x.label.toLowerCase()));
    const name = (n: number) => {
      const tail = n === 1 ? ' (copy)' : ` (copy ${n})`;
      return `${t.label.slice(0, 40 - tail.length)}${tail}`;
    };
    let n = 1;
    while (taken.has(name(n).toLowerCase())) n++;
    setEditing({ ...t, id: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, label: name(n) });
    setIsNew(true);
    setErr(null);
  };
  const isDefault = JSON.stringify(s.templates) === JSON.stringify(DEFAULT_TEMPLATES);
  return (
    <div className="settings-tab" data-testid="templates-tab">
      <div className="section-box">
        <h4>Templates for new notes</h4>
        <SettingRow id="set-templates-on" label="Offer templates on a new note" hint="Shows the 'Start with' chips (Blank and your templates) on an empty new note. Off hides them; your templates are kept.">
          <input id="set-templates-on" type="checkbox" checked={s.templatesOn} onChange={(e) => updateSettings({ templatesOn: e.target.checked })} />
        </SettingRow>
      </div>
      <div className="section-box">
        <h4>Your templates</h4>
        <p className="hint">A template fills the title and the text of a new note. Write {'{date}'} in the title to put in today's date. Blank (start from nothing) is always offered.</p>
        {s.templates.length === 0 && <div className="tree-empty">No templates yet.</div>}
        <ul className="tpl-list">
          {s.templates.map((t, i) => (
            <li key={t.id} className="tpl-item" data-testid={`tpl-row-${t.id}`}>
              <div className="tpl-item-text">
                <strong>{t.label}</strong>
                <span className="hint">{t.title ? `Title: ${t.title}` : 'No title'}</span>
              </div>
              {confirmDel === t.id ? (
                <span className="tpl-actions">
                  <span className="hint">Delete “{t.label}”?</span>
                  <button type="button" className="danger" data-testid="tpl-del-yes" onClick={() => { save(s.templates.filter((x) => x.id !== t.id)); setConfirmDel(null); }}>
                    Delete
                  </button>
                  <button type="button" onClick={() => setConfirmDel(null)}>Keep</button>
                </span>
              ) : (
                <span className="tpl-actions">
                  <button type="button" aria-label={`Move ${t.label} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                  <button type="button" aria-label={`Move ${t.label} down`} disabled={i === s.templates.length - 1} onClick={() => move(i, 1)}>↓</button>
                  <button type="button" data-testid={`tpl-edit-${t.id}`} onClick={() => { setEditing({ ...t }); setIsNew(false); setErr(null); }}>Edit</button>
                  <button type="button" data-testid={`tpl-dup-${t.id}`} disabled={s.templates.length >= MAX_TEMPLATES} title="Open a copy to edit as a new template" onClick={() => duplicate(t)}>Duplicate</button>
                  <button type="button" data-testid={`tpl-del-${t.id}`} onClick={() => setConfirmDel(t.id)}>Delete</button>
                </span>
              )}
            </li>
          ))}
        </ul>
        {editing ? (
          <div className="tpl-editor" data-testid="tpl-editor">
            <div className="field">
              <label htmlFor="tpl-name">Name</label>
              <input id="tpl-name" type="text" maxLength={40} value={editing.label} onChange={(e) => { setErr(null); setEditing({ ...editing, label: e.target.value }); }} autoFocus />
            </div>
            <div className="field">
              <label htmlFor="tpl-title">Note title</label>
              <input id="tpl-title" type="text" maxLength={120} value={editing.title} placeholder="Meeting {date}" onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
              <div className="hint">{'{date}'} becomes today's date. Leave empty to start without a title.</div>
            </div>
            <div className="field">
              <label id="tpl-body-label">Text</label>
              <TemplateBodyEditor key={editing.id} initial={editing.body} onChange={(md) => setEditing((cur) => (cur ? { ...cur, body: md.slice(0, MAX_TEMPLATE_BODY) } : cur))} />
              <div className="hint">Written like a note: use the toolbar or type / for headings, lists and checklists.</div>
            </div>
            {err && <div className="field-error" role="alert">{err}</div>}
            <div className="tpl-actions">
              <button type="button" className="primary" data-testid="tpl-save" onClick={commit}>{isNew ? 'Add template' : 'Save template'}</button>
              <button type="button" onClick={() => { setEditing(null); setErr(null); }}>Cancel</button>
            </div>
          </div>
        ) : (
          <div className="tpl-actions">
            <button
              type="button"
              data-testid="tpl-add"
              disabled={s.templates.length >= MAX_TEMPLATES}
              onClick={() => { setEditing({ id: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, label: '', title: '', body: '' }); setIsNew(true); setErr(null); }}
            >
              + Add template
            </button>
            {s.templates.length >= MAX_TEMPLATES && <span className="hint">The limit is {MAX_TEMPLATES} templates.</span>}
          </div>
        )}
      </div>
      <div className="settings-reset-row" data-testid="tab-reset">
        <span className="hint">Puts the templates back to the three you started with, and switches them on.</span>
        {confirmReset ? (
          <span className="tpl-actions">
            <button type="button" className="danger" data-testid="tpl-reset-yes" onClick={() => { updateSettings({ templatesOn: true, templates: DEFAULT_TEMPLATES.map((t) => ({ ...t })) }); setConfirmReset(false); setEditing(null); }}>
              Yes, reset
            </button>
            <button type="button" onClick={() => setConfirmReset(false)}>Keep mine</button>
          </span>
        ) : (
          <button type="button" disabled={isDefault && s.templatesOn} onClick={() => setConfirmReset(true)}>Reset Templates to defaults</button>
        )}
      </div>
    </div>
  );
}
