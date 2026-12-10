import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it('在各 TypeScript 项目执行完整规则，并提供快速语法检查', () => {
  const root = resolve(import.meta.dirname, '../..');
  const fixture = mkdtempSync(join(tmpdir(), 'delion-lint-'));
  try {
    const configs = [
      '.oxlintrc.json',
      '.oxlintrc.quick.json',
      'tsconfig.json',
      'tsconfig.main.json',
      'tsconfig.preload.json',
      'tsconfig.renderer.json',
      'tsconfig.scripts.json',
      'tsconfig.test.json',
    ];
    for (const name of configs) copyFileSync(join(root, name), join(fixture, name));
    symlinkSync(join(root, 'node_modules'), join(fixture, 'node_modules'), 'junction');

    const probes = [
      'src/core/check.ts',
      'src/app/preload/check.ts',
      'src/app/renderer/check.tsx',
      'scripts/check.ts',
      'test/check.ts',
    ];
    for (const probe of probes) {
      const path = join(fixture, probe);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'const task = () => Promise.resolve(42);\ntask();\n');
    }
    writeFileSync(
      join(fixture, 'src/app/renderer/task.ts'),
      'export const task = () => Promise.resolve(42);\n',
    );
    writeFileSync(
      join(fixture, 'src/app/renderer/check.tsx'),
      'import { task } from "@/task";\ntask();\n',
    );

    const lint = (config: string) => {
      const result = spawnSync(
        process.execPath,
        [
          join(root, 'node_modules/oxlint/bin/oxlint'),
          '--config',
          config,
          '--format=unix',
          '--deny-warnings',
          '--threads=2',
          ...probes,
        ],
        { cwd: fixture, encoding: 'utf8' },
      );
      if (result.error) throw result.error;
      return {
        status: result.status,
        output: (result.stdout + result.stderr).replaceAll('\\', '/'),
      };
    };

    const strict = lint('.oxlintrc.json');
    expect(strict.status, strict.output).toBe(1);
    for (const probe of probes)
      expect(strict.output).toMatch(
        new RegExp(
          `^${probe.replaceAll('.', '\\.')}:[^\\n]+typescript\\(no-floating-promises\\)`,
          'm',
        ),
      );

    const quick = lint('.oxlintrc.quick.json');
    expect(quick.status, quick.output).toBe(0);

    writeFileSync(join(fixture, 'scripts/check.ts'), 'export const parsed: any = 42;\n');
    const invalid = lint('.oxlintrc.quick.json');
    expect(invalid.status, invalid.output).toBe(1);
    expect(invalid.output).toContain('typescript(no-explicit-any)');
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}, 30_000);
