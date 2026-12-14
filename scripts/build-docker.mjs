// Bundles the Docker server (docker/main.ts + the Worker code it runs) into docker/dist/server.mjs, and the `reset` helper into docker/dist/reset.mjs. Run after `vite build`.
import { build } from 'esbuild';

await build({
  entryPoints: { server: 'docker/main.ts', reset: 'docker/reset-cli.ts' },
  outdir: 'docker/dist',
  entryNames: '[name]',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: false,
  minify: false,
  legalComments: 'none',
  // node:sqlite and the other node: modules come with Node itself
  logLevel: 'info',
});
