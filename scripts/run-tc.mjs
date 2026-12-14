import { build } from 'esbuild';
await build({ entryPoints: ['tests/transcribe-check.ts'], bundle: true, platform: 'node', format: 'esm', outfile: '.test-out/transcribe-check.mjs', external: ['playwright'], logLevel: 'warning' });
await import(new URL('/home/claude/cloudnotes/.test-out/transcribe-check.mjs', 'file:///').href);
