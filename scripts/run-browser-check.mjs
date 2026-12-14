import { build } from 'esbuild';
await build({ entryPoints: ['tests/browser-check.ts'], bundle: true, platform: 'node', format: 'esm', outfile: '.test-out/browser-check.mjs', external: ['playwright'], logLevel: 'warning' });
await import(new URL('../.test-out/browser-check.mjs', import.meta.url).href);
