import { defineConfig } from 'vitest/config';
import { baseExclude, sharedDefine, sharedResolve, sharedTest } from './vitest.shared';

export default defineConfig({
  resolve: sharedResolve,
  define: sharedDefine,
  test: {
    ...sharedTest,
    include: ['test/**/*.system.test.ts'],
    exclude: baseExclude,
    testTimeout: 30_000,
  },
});
