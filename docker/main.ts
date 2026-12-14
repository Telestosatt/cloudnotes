/** Starts CloudNotes in Docker. All settings come from environment variables (see docker/.env.example). */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createAssets } from './assets';
import { SqliteKV } from './kv';
import { createServer } from './server';
import { installShims } from './shims';
import { createWorkersAi } from './workers-ai';

const e = process.env;
const fail = (m: string): never => {
  console.error(`Cannot start: ${m}`);
  process.exit(1);
};

installShims();
if (!e.SESSION_SECRET || e.SESSION_SECRET.length < 32) fail('set SESSION_SECRET to a random text of at least 32 characters.');
if (!e.MASTER_PASSWORD) fail('set MASTER_PASSWORD (the password you sign in with).');
let publicUrl: string | undefined;
if (e.PUBLIC_URL) {
  try {
    const u = new URL(e.PUBLIC_URL);
    publicUrl = u.origin;
  } catch {
    fail('PUBLIC_URL must look like https://notes.example.com');
  }
}
const dataDir = e.DATA_DIR || '/data';
mkdirSync(dataDir, { recursive: true });
const port = Number(e.PORT || 8787);
const kv = new SqliteKV(path.join(dataDir, 'cloudnotes.db'));
const assets = await createAssets(e.STATIC_DIR || path.resolve('dist'));
const ai = e.CF_ACCOUNT_ID && e.CF_API_TOKEN ? createWorkersAi(e.CF_ACCOUNT_ID, e.CF_API_TOKEN) : undefined;

const server = createServer({
  kv,
  assets,
  ai,
  trustProxy: /^(1|true|yes)$/i.test(e.TRUST_PROXY ?? ''),
  publicUrl,
  vars: {
    MASTER_PASSWORD: e.MASTER_PASSWORD,
    SESSION_SECRET: e.SESSION_SECRET,
    REWRITE_MODEL: e.REWRITE_MODEL || undefined,
    CF_ANALYTICS_TOKEN: e.CF_ANALYTICS_TOKEN || undefined,
    CF_ACCOUNT_ID: e.CF_ACCOUNT_ID || undefined,
    MEDIA_MAX_REQUEST_MB: e.MEDIA_MAX_REQUEST_MB || undefined,
    MEDIA_MAX_PARTS: e.MEDIA_MAX_PARTS || undefined,
  },
});
server.listen(port, e.HOST || '0.0.0.0', () => console.log(`CloudNotes is listening on port ${port}${ai ? '' : ' (AI tools off: CF_ACCOUNT_ID / CF_API_TOKEN not set)'}`));

const stop = () => {
  server.close(() => {
    kv.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 10_000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
