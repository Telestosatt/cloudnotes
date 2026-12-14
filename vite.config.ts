import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

/** Puts a build id into the service worker (public/sw.js), so each new build is a new worker and the page offers a Reload. */
function serviceWorkerBuildId(): Plugin {
  return {
    name: 'cloudnotes-sw-build-id',
    apply: 'build',
    closeBundle() {
      const file = path.resolve('dist', 'sw.js');
      if (!existsSync(file)) return;
      // the id comes from the built files, so an unchanged app keeps the same worker
      const index = readFileSync(path.resolve('dist', 'index.html'), 'utf8');
      const id = createHash('sha256').update(index).digest('hex').slice(0, 12);
      writeFileSync(file, readFileSync(file, 'utf8').replace('__BUILD_ID__', id));
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorkerBuildId()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false },
});
