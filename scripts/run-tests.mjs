// Bundles each tests/*.test.ts(x) file with esbuild and runs it with Node. Usage: npm test [-- name-filter]
import { build } from 'esbuild';
import { readdirSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const filter = process.argv[2] ?? '';
const files = readdirSync('tests').filter((f) => /\.test\.tsx?$/.test(f) && f.includes(filter));
mkdirSync('.test-out', { recursive: true });
let failed = false;
for (const f of files) {
  const out = path.join('.test-out', f.replace(/\.tsx?$/, '.cjs'));
  await build({
    entryPoints: [path.join('tests', f)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: out,
    jsx: 'automatic',
    external: ['jsdom'],
    loader: { '.css': 'empty' },
    // Vite-style asset imports (`file.svg?url`) have no meaning in the tests: they just give a name.
    plugins: [
      {
        name: 'asset-url',
        setup(b) {
          b.onResolve({ filter: /\?url$/ }, (a) => ({ path: a.path, namespace: 'asset-url' }));
          b.onLoad({ filter: /.*/, namespace: 'asset-url' }, (a) => ({ contents: `export default ${JSON.stringify(a.path)};`, loader: 'js' }));
        },
      },
    ],
    logLevel: 'warning',
  });
  console.log(`\n=== ${f}`);
  const r = spawnSync(process.execPath, [out], { stdio: 'inherit' });
  if (r.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
