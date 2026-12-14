import { build } from 'esbuild';
await build({ entryPoints: ['tests/responsive-shots.ts'], bundle: true, platform: 'node', format: 'esm', outfile: '.test-out/responsive-shots.mjs', external: ['playwright'], logLevel: 'warning' });
await import(new URL('../.test-out/responsive-shots.mjs', import.meta.url).href);
