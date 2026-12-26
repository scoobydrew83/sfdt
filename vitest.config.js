import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        extends: false,
        test: {
          name: 'cli',
          include: ['test/**/*.test.js'],
          setupFiles: ['./test/setup-env.js', './test/setup-supertest-origin.js'],
        },
      },
      './extension/vitest.config.ts',
      './packages/flow-core/vitest.config.ts',
      './packages/plugin/vitest.config.ts',
      './packages/trailhead-client/vitest.config.ts',
      './host/vitest.config.js',
      './gui/vitest.config.js',
      './vscode/vitest.config.ts',
    ],
  },
});
