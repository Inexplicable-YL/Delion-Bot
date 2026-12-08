import { defineConfig } from 'vitest/config';
import { baseExclude, sharedDefine, sharedResolve, sharedTest } from './vitest.shared';

export default defineConfig({
  resolve: sharedResolve,
  define: sharedDefine,
  test: {
    ...sharedTest,
    exclude: [...baseExclude, 'test/**/*.system.test.ts'],
  },
});
