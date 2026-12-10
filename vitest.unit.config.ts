import { defineConfig } from 'vitest/config';
import thresholds from './scripts/baselines/coverage.json' with { type: 'json' };
import { baseExclude, sharedDefine, sharedResolve, sharedTest } from './vitest.shared';

export default defineConfig({
  resolve: sharedResolve,
  define: sharedDefine,
  test: {
    ...sharedTest,
    exclude: [...baseExclude, 'test/**/*.system.test.ts'],
    coverage: { ...sharedTest.coverage, thresholds },
  },
});
