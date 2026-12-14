/**
 * `docker exec cloudnotes reset <what>` runs one fix at once; `docker exec -it cloudnotes reset` shows a numbered menu
 * (it lists what would go and asks before deleting). The work is in reset.ts.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { JOBS, NAMES, menu, palette, peek, runReset, usage } from './reset';

const c = palette(!!process.stdout.isTTY && !process.env.NO_COLOR);
const arg = process.argv[2] ?? '';
const wantsMenu = arg === 'menu' || (!arg && !!process.stdin.isTTY);

if (!arg && !wantsMenu) {
  console.log(usage(c));
  process.exit(0);
}
if (arg && !wantsMenu && !JOBS[arg]) {
  console.log(`Unknown: "${arg}"\n\n${usage(c)}`);
  process.exit(1);
}
const file = path.join(process.env.DATA_DIR || '/data', 'cloudnotes.db');
if (!existsSync(file)) {
  console.error(`No settings database at ${file}. Is the /data volume mounted, and has the app started once?`);
  process.exit(1);
}
const db = new DatabaseSync(file);
db.exec('PRAGMA busy_timeout = 5000');

if (!wantsMenu) {
  console.log(runReset(db, arg, c));
} else {
  // answers are read line by line; if the input ends (piped, or Ctrl+D) every further question counts as "no"
  const rl = createInterface({ input: process.stdin, terminal: !!process.stdin.isTTY });
  const lines: string[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  rl.on('line', (l) => (lines.push(l), wake?.()));
  rl.on('close', () => ((ended = true), wake?.()));
  const ask = async (q: string): Promise<string> => {
    process.stdout.write(q);
    while (!lines.length && !ended) await new Promise<void>((r) => (wake = r));
    wake = null;
    if (!lines.length) {
      process.stdout.write('\n');
      return 'q';
    }
    return lines.shift()!.trim().toLowerCase();
  };
  console.log(menu(c));
  const pick = await ask(`Type a number (1-${NAMES.length}) or q: `);
  const what = NAMES[Number(pick) - 1];
  if (!what) {
    console.log(pick === 'q' || pick === '' ? 'Nothing changed.' : `"${pick}" is not on the list. Nothing changed.`);
  } else {
    const seen = peek(db, what);
    console.log('');
    if (!seen.names.length) {
      console.log(runReset(db, what, c));
    } else {
      console.log(c.bold(`${JOBS[what].title}: this will remove`));
      for (const n of seen.names) console.log(`  ${c.yellow('•')} ${n}`);
      console.log('');
      const yes = await ask(`Go ahead? ${c.dim('[y/N]')} `);
      console.log('');
      console.log(yes === 'y' || yes === 'yes' ? runReset(db, what, c) : 'Nothing changed.');
    }
  }
  rl.close();
}
db.close();
