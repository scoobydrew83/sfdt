import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'happy-dom',
    environmentOptions: {
      happyDOM: {
        // GUARD(test: extension/test/spa-router.test.ts::fires listener on URL change after a DOM mutation): history calls with a Salesforce address would be refused
        url: 'https://x.lightning.force.com/',
      },
    },
    setupFiles: ['./test/setup.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname),
      '~': path.resolve(__dirname),
    },
  },
});
