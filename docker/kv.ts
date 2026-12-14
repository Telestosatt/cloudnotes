/**
 * A small stand-in for Cloudflare KV, kept in one SQLite file (so it survives restarts in a Docker volume).
 * It offers exactly what the app uses: get (text or json), put (with an optional lifetime), delete and list by prefix.
 * Keys that have expired behave as if they were gone, like in KV.
 */
import { DatabaseSync } from 'node:sqlite';

interface ListOptions {
  prefix?: string;
  cursor?: string;
  limit?: number;
}
interface ListResult {
  keys: { name: string }[];
  list_complete: boolean;
  cursor?: string;
}

const PURGE_EVERY_MS = 10 * 60 * 1000;

export class SqliteKV {
  private db: DatabaseSync;
  private timer?: ReturnType<typeof setInterval>;

  /** `file` is a path, or ':memory:' for tests. `now` can be replaced to test expiry. */
  constructor(
    file: string,
    private now: () => number = Date.now,
  ) {
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER) WITHOUT ROWID');
    this.db.exec('CREATE INDEX IF NOT EXISTS kv_expires ON kv (expires_at) WHERE expires_at IS NOT NULL');
    this.purge();
    this.timer = setInterval(() => this.purge(), PURGE_EVERY_MS);
    this.timer.unref?.();
  }

  /** Removes keys that have run out. Reads ignore them anyway; this only keeps the file small. */
  purge(): number {
    return Number(this.db.prepare('DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= ?').run(this.now()).changes);
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.db.close();
  }

  async get(key: string, type?: 'text' | 'json' | { type?: 'text' | 'json' }): Promise<unknown> {
    const kind = typeof type === 'string' ? type : type?.type;
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)').get(key, this.now()) as
      | { value: string }
      | undefined;
    if (!row) return null;
    return kind === 'json' ? JSON.parse(row.value) : row.value;
  }

  async put(key: string, value: string, options: { expirationTtl?: number; expiration?: number } = {}): Promise<void> {
    let expiresAt: number | null = null;
    if (options.expirationTtl !== undefined) expiresAt = this.now() + options.expirationTtl * 1000;
    else if (options.expiration !== undefined) expiresAt = options.expiration * 1000;
    this.db
      .prepare('INSERT INTO kv (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at')
      .run(key, String(value), expiresAt);
  }

  async delete(key: string): Promise<void> {
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
  }

  /** Keys in alphabetical order. A page ends with `cursor` when there are more; pass it back to continue. */
  async list(options: ListOptions = {}): Promise<ListResult> {
    const prefix = options.prefix ?? '';
    const limit = Math.min(Math.max(options.limit ?? 1000, 1), 1000);
    const after = options.cursor ?? '';
    // LIKE would need escaping; comparing against the prefix and the next possible string is exact
    const rows = this.db
      .prepare(
        `SELECT key FROM kv WHERE key >= ? AND key > ? AND substr(key, 1, ?) = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY key LIMIT ?`,
      )
      .all(prefix, after, prefix.length, prefix, this.now(), limit + 1) as { key: string }[];
    const page = rows.slice(0, limit);
    const complete = rows.length <= limit;
    return { keys: page.map((r) => ({ name: r.key })), list_complete: complete, ...(complete ? {} : { cursor: page[page.length - 1].key }) };
  }
}
