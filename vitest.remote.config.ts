import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': resolve('src/app/renderer') } },
  test: {
    include: ['test/**/*.remote.test.ts'],
    globalSetup: ['test/modules/remotes/main/remote-host-setup.ts'],
    setupFiles: ['test/core/host-mock.ts'],
    fileParallelism: false,
    testTimeout: 240_000,
  },
});
