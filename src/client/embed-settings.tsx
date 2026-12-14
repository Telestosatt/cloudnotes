import { useState } from 'react';
import { MAX_EMBED_SITES, normalizeSite } from '../shared/embed';
import { updateSettings, useSettings } from './settings';

/**
 * Settings → Embedded → Allowed sites for embeds: the sites whose players may be shown inside notes. Each site also
 * covers its sub-sites ("youtube.com" allows www.youtube.com). Saved with the other settings, so it follows you.
 */
export function EmbedSitesSection() {
  const s = useSettings();
  const [draft, setDraft] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const sites = s.embedSites;

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const host = normalizeSite(draft);
    if (!host) {
      setErr('Type a site such as vimeo.com or www.youtube.com (a full link works too).');
      return;
    }
    if (sites.includes(host)) {
      setErr(`${host} is already on the list.`);
      return;
    }
    if (sites.length >= MAX_EMBED_SITES) {
      setErr(`The list holds at most ${MAX_EMBED_SITES} sites.`);
      return;
    }
    updateSettings({ embedSites: [...sites, host] });
    setDraft('');
    setErr(null);
  };

  return (
    <form className="section-box" onSubmit={add} data-testid="embed-sites">
      <h4>Allowed sites for embeds</h4>
      <p className="hint" style={{ marginTop: 0 }}>
        Players from these sites (a YouTube video, your cloud's video page …) may be shown inside your notes. Every other site
        stays blocked. A site also covers its sub-sites: <code>youtube.com</code> allows <code>www.youtube.com</code>. After a
        change, reload the app once so the browser uses the new list.
      </p>
      {sites.length === 0 ? (
        <p className="hint embed-sites-empty">No site is allowed: embeds show as links only.</p>
      ) : (
        <ul className="embed-sites" aria-label="Allowed sites">
          {sites.map((h) => (
            <li key={h} className="embed-site">
              <span className="embed-site-name">{h}</span>
              <button type="button" className="embed-site-remove" aria-label={`Remove ${h}`} title={`Remove ${h}`} onClick={() => updateSettings({ embedSites: sites.filter((x) => x !== h) })}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="field embed-site-add">
        <label htmlFor="embed-site-input">Add a site</label>
        <div className="embed-site-add-row">
          <input
            id="embed-site-input"
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="vimeo.com"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setErr(null);
            }}
          />
          <button type="submit" className="primary" disabled={!draft.trim()}>
            Add
          </button>
        </div>
        {err && (
          <div className="embed-site-err" role="alert">
            {err}
          </div>
        )}
      </div>
    </form>
  );
}
