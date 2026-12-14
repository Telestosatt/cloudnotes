import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type DavPublicProfile, type NotesConfig, type BookmarksConfig } from '../api';
import { PasswordInput, lastOf } from '../ui-common';

export function CloudStorageTab({
  onUnauthorized,
  hasUnsaved,
  confirmLeave,
}: {
  onUnauthorized: () => void;
  hasUnsaved: boolean;
  confirmLeave: (action: string) => boolean;
}) {
  const [profiles, setProfiles] = useState<DavPublicProfile[]>([]);
  const [listState, setListState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [baseFolder, setBaseFolder] = useState('/CloudNotes');
  const [rootLabel, setRootLabel] = useState('');

  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.webdavProfiles();
      setProfiles(res.profiles);
      setActiveId(res.activeId);
      setListState('ready');
      if (res.profiles.length === 0) {
        setEditingId('new');
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onUnauthorized();
      setListState('failed');
    }
  }, [onUnauthorized]);

  useEffect(() => {
    load();
  }, [load]);

  // New / Edit: bring the form into view (it opens under Active Profile, which may be above the visible part of a long tab)
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (editingId) formRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [editingId]);

  function startNew() {
    setEditingId('new');
    setName('');
    setUrl('');
    setUsername('');
    setPassword('');
    setBaseFolder('/CloudNotes');
    setRootLabel('');
    setNotice(null);
  }

  function startEdit(p: DavPublicProfile) {
    setEditingId(p.id);
    setName(p.name);
    setUrl(p.url);
    setUsername(p.username);
    setPassword('');
    setBaseFolder(p.baseFolder);
    setRootLabel(p.rootLabel ?? '');
    setNotice(null);
  }

  async function handleActiveChange(nextId: string) {
    if (nextId === activeId) return;
    if (!confirmLeave('Switch the cloud storage')) return;
    setNotice(null);
    setBusy(true);
    try {
      await api.setActiveProfile(nextId);
      setActiveId(nextId);
      setNotice({ kind: 'ok', text: 'Active cloud profile updated.' });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Failed to switch profile.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleTest() {
    setNotice(null);
    setBusy(true);
    try {
      const res = await api.testProfile({
        id: editingId && editingId !== 'new' ? editingId : undefined,
        name: name || 'Test',
        url,
        username,
        password,
        baseFolder,
        rootLabel,
      });
      setNotice({ kind: res.ok ? 'ok' : 'err', text: res.message });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Test failed.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    // Changing the profile that is in use reloads the notes, which would drop the open note's unsaved edits.
    if (editingId && editingId !== 'new' && editingId === activeId && !confirmLeave('Save the changes to the active cloud storage')) return;
    setNotice(null);
    setBusy(true);
    try {
      if (editingId === 'new') {
        const res = await api.createProfile({ name, url, username, password, baseFolder, rootLabel });
        setActiveId(res.activeId);
        setEditingId(null);
        setNotice({ kind: 'ok', text: `Saved profile "${res.profile.name}".` });
      } else if (editingId) {
        const res = await api.updateProfile(editingId, {
          name,
          url,
          username,
          password,
          baseFolder,
          rootLabel,
        });
        setEditingId(null);
        setNotice({ kind: 'ok', text: `Updated profile "${res.profile.name}".` });
      }
      await load();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Save failed.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(p: DavPublicProfile) {
    if (!window.confirm(`Delete WebDAV profile "${p.name}"?`)) return;
    if (p.id === activeId && !confirmLeave('Delete the active cloud storage')) return;
    setNotice(null);
    setBusy(true);
    try {
      await api.deleteProfile(p.id);
      if (editingId === p.id) setEditingId(null);
      setNotice({ kind: 'ok', text: `Deleted "${p.name}".` });
      await load();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Delete failed.' });
    } finally {
      setBusy(false);
    }
  }

  const activeProfile = profiles.find((p) => p.id === activeId) ?? null;

  return (
    <div>
      {notice && <div className={`banner ${notice.kind}`}>{notice.text}</div>}
      {hasUnsaved && (
        <div className="banner err" role="note" data-testid="unsaved-warning">
          The open note has unsaved changes. Switching, editing or deleting the active cloud storage reloads your notes and discards them. Close
          Settings and save the note first to keep them.
        </div>
      )}

      <div className="section-box">
        <h4>Active Profile</h4>
        {listState === 'loading' ? (
          <p className="hint" style={{ margin: 0 }} data-testid="profiles-loading">
            Loading…
          </p>
        ) : listState === 'failed' ? (
          <p className="hint" style={{ margin: 0 }}>
            Could not load your cloud storage profiles. Close Settings and open it again to retry.
          </p>
        ) : profiles.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>
            No profiles configured yet. Fill out the form below to add your first WebDAV cloud.
          </p>
        ) : (
          <>
            <div className="row" style={{ marginBottom: '0.65rem' }}>
              <select
                value={activeId ?? ''}
                onChange={(e) => handleActiveChange(e.target.value)}
                disabled={busy}
                style={{ flex: 1, minWidth: '200px' }}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — {p.baseFolder}
                  </option>
                ))}
              </select>
              <button type="button" onClick={startNew} disabled={busy}>
                + New
              </button>
              {activeProfile && (
                <>
                  <button type="button" onClick={() => startEdit(activeProfile)} disabled={busy}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => handleDelete(activeProfile)}
                    disabled={busy}
                  >
                    Delete
                  </button>
                </>
              )}
            </div>
            {activeProfile && (
              <div className="hint">
                Endpoint: <code>{activeProfile.url}</code> · User: <code>{activeProfile.username}</code>
              </div>
            )}
          </>
        )}
      </div>

      {editingId && (
        <form className="section-box" onSubmit={handleSave} ref={formRef}>
          <h4>{editingId === 'new' ? 'Add WebDAV Profile' : 'Edit WebDAV Profile'}</h4>

          <div className="field">
            <label htmlFor="dav-name">Cloud Storage Name</label>
            <input
              id="dav-name"
              required
              placeholder="Koofr"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="dav-url">WebDAV Url</label>
            <input
              id="dav-url"
              type="url"
              required
              placeholder="https://app.koofr.net/dav/Koofr"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="dav-user">Username</label>
            <input
              id="dav-user"
              required
              placeholder="you@example.com"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="dav-pass">
              Password {editingId !== 'new' && '(leave blank to keep saved password)'}
            </label>
            <PasswordInput
              id="dav-pass"
              required={editingId === 'new'}
              placeholder={editingId === 'new' ? 'App-specific WebDAV password' : '••••••••'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="dav-folder">Notes Base Folder</label>
            <input
              id="dav-folder"
              required
              placeholder="/CloudNotes"
              value={baseFolder}
              onChange={(e) => setBaseFolder(e.target.value)}
            />
            <div className="hint">
              Created automatically on your WebDAV server if it does not exist yet.
            </div>
          </div>

          <div className="field">
            <label htmlFor="dav-rootlabel">Display name of the top folder (optional)</label>
            <input
              id="dav-rootlabel"
              maxLength={40}
              placeholder={lastOf(baseFolder) || 'Notes'}
              value={rootLabel}
              onChange={(e) => setRootLabel(e.target.value)}
            />
            <div className="hint">
              Optional. The grey name is what the top folder shows now. Type your own to show it instead in the folder tree, search and Move. This only
              changes what you see here. Your storage folder is not renamed. Clear the field to go back to the grey name. ({rootLabel.length}/40)
            </div>
          </div>

          <div className="row">
            <button type="submit" className="primary" disabled={busy}>
              Save Profile
            </button>
            <button type="button" onClick={handleTest} disabled={busy}>
              Test Connection
            </button>
            {profiles.length > 0 && (
              <button type="button" onClick={() => setEditingId(null)} disabled={busy}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}

      {activeProfile && <NoteIdSettings key={`note-${activeProfile.id}`} onUnauthorized={onUnauthorized} />}
      {activeProfile && <BookmarkIdSettings key={`bookmark-${activeProfile.id}`} onUnauthorized={onUnauthorized} />}
    </div>
  );
}

function NoteIdSettings({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [cfg, setCfg] = useState<NotesConfig | null>(null);
  const [prefix, setPrefix] = useState('NT-');
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .notesConfig()
      .then((c) => {
        setCfg(c);
        setPrefix(c.idPrefix);
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) return onUnauthorized();
        setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Could not load note ID settings.' });
      });
  }, [onUnauthorized]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      const c = await api.setNotesConfig(prefix.trim());
      setCfg(c);
      setPrefix(c.idPrefix);
      setNotice({ kind: 'ok', text: `New notes will be numbered ${c.idPrefix}${c.nextNumber}, ${c.idPrefix}${c.nextNumber + 1}, ...` });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onUnauthorized();
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Could not save the prefix.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="section-box" onSubmit={handleSave}>
      <h4>Note IDs</h4>
      {notice && <div className={`banner ${notice.kind}`}>{notice.text}</div>}
      <div className="field">
        <label htmlFor="id-prefix">ID prefix</label>
        <input
          id="id-prefix"
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
          maxLength={11}
          placeholder="NT-"
          autoComplete="off"
          disabled={!cfg}
        />
        <div className="hint">
          Letters or digits, ending with “-” (default NT-). Applies to new notes only; existing notes keep their IDs, and a note
          keeps its ID when its title changes.
        </div>
      </div>
      <button type="submit" className="primary" disabled={busy || !cfg}>
        Save prefix
      </button>
    </form>
  );
}

function BookmarkIdSettings({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [cfg, setCfg] = useState<BookmarksConfig | null>(null);
  const [prefix, setPrefix] = useState('BM-');
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .bookmarksConfig()
      .then((c) => {
        setCfg(c);
        setPrefix(c.idPrefix);
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) return onUnauthorized();
        setNotice({ kind: 'err', text: e instanceof Error ? e.message : 'Could not load bookmark ID settings.' });
      });
  }, [onUnauthorized]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      const c = await api.setBookmarksConfig(prefix.trim());
      setCfg(c);
      setPrefix(c.idPrefix);
      setNotice({ kind: 'ok', text: `New bookmarks will be numbered ${c.idPrefix}${c.nextNumber}, ${c.idPrefix}${c.nextNumber + 1}, ...` });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onUnauthorized();
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Could not save the prefix.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="section-box" onSubmit={handleSave}>
      <h4>Bookmark IDs</h4>
      {notice && <div className={`banner ${notice.kind}`}>{notice.text}</div>}
      <div className="field">
        <label htmlFor="bookmark-id-prefix">ID prefix</label>
        <input
          id="bookmark-id-prefix"
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
          maxLength={11}
          placeholder="BM-"
          autoComplete="off"
          disabled={!cfg}
        />
        <div className="hint">
          Letters or digits, ending with “-” (default BM-). Applies to new bookmarks only, once that feature ships; existing
          bookmarks would keep their IDs the same way notes do.
        </div>
      </div>
      <button type="submit" className="primary" disabled={busy || !cfg}>
        Save prefix
      </button>
    </form>
  );
}
