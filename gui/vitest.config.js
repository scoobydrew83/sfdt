import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    // GUARD(test: test/repo-tools-guards.test.js::jsdom is declared at the root as well, where vitest looks for it): vitest resolves jsdom from the root and misses the copy in gui
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.js'],
  },
});
