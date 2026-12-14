/**
 * "Locked out?" helpers for the Docker copy, the same fixes the Cloudflare copy does by deleting KV keys.
 * Each one deletes a few rows of the settings database and lists exactly what went. Nothing here touches your notes.
 */
import type { DatabaseSync } from 'node:sqlite';

interface Job {
  /** The line in the numbered menu. */
  title: string;
  /** One line for `reset` with no name. */
  summary: string;
  /** Exact keys to delete. */
  keys?: string[];
  /** Key prefixes to delete (everything that starts with it). */
  prefixes?: string[];
  /** Show only how many rows matched a prefix, not their names (session ids are not for the screen). */
  countOnly?: boolean;
  /** What to say afterwards; `n` is how many rows went. */
  done: (n: number) => string;
}

export const JOBS: Record<string, Job> = {
  '2fa': {
    title: 'Turn 2FA off',
    summary: 'turn 2FA off (lost the authenticator and the recovery codes)',
    keys: ['totp', 'totp_pending', 'recovery_codes'],
    done: (n) => (n ? '2FA removed. Sign in with your password alone, then turn 2FA on again in Settings → Security.' : '2FA was not on. Nothing changed.'),
  },
  password: {
    title: 'Forget the password I changed in the app',
    summary: 'forget a password you changed in the app (MASTER_PASSWORD from .env works again)',
    keys: ['auth_password'],
    done: (n) =>
      n
        ? 'The password you set in the app is removed. Sign in with MASTER_PASSWORD from your .env file (cat .env on the server shows it), then set a new one in Settings → Security.'
        : 'No password had been changed in the app, so MASTER_PASSWORD from your .env file is already the one that works. Nothing changed.',
  },
  applock: {
    title: 'Remove the App Lock PIN',
    summary: 'remove the App Lock PIN (set a new one in Settings)',
    keys: ['applock_pin', 'applock_state'],
    done: (n) => (n ? 'The App Lock PIN is removed. Set a new one in Settings → Security if you want App Lock.' : 'No App Lock PIN was set. Nothing changed.'),
  },
  lockout: {
    title: 'Clear "too many wrong passwords" blocks',
    summary: 'clear "too many wrong passwords" blocks and the App Lock PIN cooldown',
    prefixes: ['fail:'],
    keys: ['applock_state'],
    done: (n) => (n ? 'Blocks cleared. You can try to sign in again now.' : 'Nothing was blocked. Nothing changed.'),
  },
  sessions: {
    title: 'Sign out every device',
    summary: 'sign out every device',
    prefixes: ['session:'],
    countOnly: true,
    done: (n) => (n ? `Signed out ${n} session${n === 1 ? '' : 's'}. Everyone signs in again.` : 'Nobody was signed in. Nothing changed.'),
  },
};

export const NAMES = Object.keys(JOBS);

/** Terminal colours, or none (when output is piped, or NO_COLOR is set). */
export function palette(on: boolean) {
  const w = (code: string) => (s: string) => (on ? `\x1b[${code}m${s}\x1b[0m` : s);
  return { bold: w('1'), dim: w('2'), green: w('32'), yellow: w('33'), cyan: w('36'), red: w('31') };
}
type Pal = ReturnType<typeof palette>;

export function usage(c: Pal = palette(false)): string {
  const pad = Math.max(...NAMES.map((n) => n.length));
  return [
    c.bold('CloudNotes reset') + c.dim('  (fixes for a forgotten password or 2FA)'),
    '',
    ...NAMES.map((n) => `  ${c.cyan(`reset ${n.padEnd(pad)}`)}  ${JOBS[n].summary}`),
    '',
    `For a numbered menu: ${c.cyan('sudo docker exec -it cloudnotes reset')}`,
    c.dim('Your notes are never touched: they stay in your cloud storage.'),
  ].join('\n');
}

export function menu(c: Pal = palette(false)): string {
  return [
    '',
    c.bold('CloudNotes reset') + c.dim('  (your notes are never touched)'),
    c.dim('─'.repeat(40)),
    ...NAMES.map((n, i) => `  ${c.cyan(`${i + 1})`)} ${JOBS[n].title}`),
    `  ${c.cyan('q)')} Quit`,
    '',
  ].join('\n');
}

/** The rows a job would delete right now, as names to show. */
export function peek(db: DatabaseSync, what: string): { names: string[]; notSet: string[]; count: number } {
  const job = JOBS[what];
  const names: string[] = [];
  const notSet: string[] = [];
  let count = 0;
  for (const k of job.keys ?? []) {
    if (db.prepare('SELECT 1 FROM kv WHERE key = ?').get(k)) {
      names.push(k);
      count++;
    } else notSet.push(k);
  }
  for (const p of job.prefixes ?? []) {
    const rows = db.prepare('SELECT key FROM kv WHERE substr(key, 1, ?) = ? ORDER BY key').all(p.length, p) as { key: string }[];
    count += rows.length;
    if (job.countOnly) {
      if (rows.length) names.push(`${p}*  (${rows.length} ${rows.length === 1 ? 'entry' : 'entries'})`);
    } else names.push(...rows.map((r) => r.key));
  }
  return { names, notSet, count };
}

/** Deletes what `peek` lists and returns the screen text. */
export function runReset(db: DatabaseSync, what: string, c: Pal = palette(false)): string {
  const job = JOBS[what];
  if (!job) return `Unknown: "${what}"\n\n${usage(c)}`;
  const seen = peek(db, what);
  for (const k of job.keys ?? []) db.prepare('DELETE FROM kv WHERE key = ?').run(k);
  for (const p of job.prefixes ?? []) db.prepare('DELETE FROM kv WHERE substr(key, 1, ?) = ?').run(p.length, p);
  const lines: string[] = [];
  if (seen.names.length || seen.notSet.length) {
    lines.push(c.bold('Removed from the settings database:'));
    for (const n of seen.names) lines.push(`  ${c.green('✓')} ${n}`);
    for (const n of seen.notSet) lines.push(`  ${c.dim(`– ${n}  (was not set)`)}`);
    lines.push('');
  }
  lines.push(`${seen.count ? c.green('✔') : c.yellow('•')} ${job.done(seen.count)}`);
  return lines.join('\n');
}
