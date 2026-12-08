import { delimiter, resolve } from 'node:path';
import type { UserConfig } from 'vitest/config';

export const baseExclude = [
  '**/node_modules/**',
  '**/dist/**',
  '**/out/**',
  '**/.{idea,git,cache,output,temp}/**',
  '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*',
  '.tools/**',
  '**/*.remote.test.ts',
];

export const sharedTest = {
  include: ['test/**/*.test.{ts,tsx}'],
  // 限制并发，避免慢用例在满载时超过默认 5s 超时。
  maxWorkers: 4,
  setupFiles: ['test/core/host-mock.ts'],
  coverage: {
    provider: 'v8',
    reporter: ['text-summary', 'json-summary'],
    reportsDirectory: 'coverage',
    include: ['src/**/*.{ts,tsx}'],
    reportOnFailure: true,
  },
  // 单元测试不启动 Electron，也需能找到应用随包分发的搜索工具。
  env: {
    PATH: [
      resolve('vendor/bin', process.platform === 'darwin' ? `darwin-${process.arch}` : ''),
      process.env.PATH ?? '',
    ].join(delimiter),
  },
} satisfies UserConfig['test'];

export const sharedResolve = { alias: { '@': resolve('src/app/renderer') } };

export const sharedDefine = {
  __FILE_ICONS_DIR__: JSON.stringify(
    resolve('node_modules/material-icon-theme/icons').replaceAll('\\', '/'),
  ),
};
