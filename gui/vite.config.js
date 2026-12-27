import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    // GUARD(test: test/repo-tools-guards.test.js::the dashboard bundle ships the licenses of what it bundles): the licenses of bundled packages must ship with the copy
    // copy. Vite collects every bundled package's license into this file, which
    license: { fileName: 'THIRD_PARTY_LICENSES.md' },
    rollupOptions: {
      input: resolve(__dirname, 'index.html'),
    },
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:7654',
        changeOrigin: true,
      },
    },
  },
});
