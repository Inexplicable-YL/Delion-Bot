import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  countInventory,
  sourceAllowanceIncreases,
  verifyInventory,
} from '../../scripts/check/baseline-inventory';
import { brokenMarkdownLinks } from '../../scripts/check/check-docs';
import { sourceFindings } from '../../scripts/check/verify-source-baseline';

it('源码基线识别语法变动，允许格式编辑，并要求删除失效条目', () => {
  const root = mkdtempSync(join(tmpdir(), 'nisyro-inventory-'));
  const baseline = 'source.json';
  const file = 'src/example.ts';
  try {
    const original = sourceFindings(file, 'load() as unknown as Result; try { run(); } catch {}');
    expect(original.map(({ rule }) => rule)).toEqual(['assertion-to-unknown', 'empty-catch']);
    writeFileSync(join(root, baseline), JSON.stringify(countInventory(original)));
    const formatted = sourceFindings(
      file,
      'load() as /* note */\n unknown as Result; try {\n run();\n } catch {}',
    );
    expect(() => verifyInventory(root, baseline, formatted, false)).not.toThrow();

    const changed = sourceFindings(file, 'load() as unknown as Other; try { run(); } catch {}');
    expect(() => verifyInventory(root, baseline, changed, true)).toThrow('assertion-to-unknown');
    expect(() => verifyInventory(root, baseline, [...original, ...original], true)).toThrow(
      'empty-catch',
    );
    expect(() => verifyInventory(root, baseline, [], false)).toThrow('stale allowances');
    verifyInventory(root, baseline, [], true);
    expect(JSON.parse(readFileSync(join(root, baseline), 'utf8'))).toEqual({});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('源码检查定位新的 React 渲染限制和尖括号断言', () => {
  const findings = sourceFindings(
    'src/ui/Probe.tsx',
    `import { useMemo as cache } from 'react';
     let request = 0;
     export const Probe = () => {
       let active = true;
       setTimeout(() => {}, 10);
       return <div />;
     };`,
  );
  expect(findings.map(({ rule }) => rule)).toEqual([
    'manual-react-memo',
    'renderer-module-variable',
    'renderer-active-guard',
    'timer-during-render',
  ]);
  expect(sourceFindings('src/example.ts', 'const result = <any>value;')[0]?.rule).toBe(
    'assertion-to-any',
  );
});

it('源码基线允许指纹随标识符更名迁移，但拒绝文件允许次数增长', () => {
  const file = 'test/example.test.ts';
  const before = countInventory(sourceFindings(file, 'window.sourceApi as unknown as Result;'));
  const renamed = countInventory(sourceFindings(file, 'window.renamedApi as unknown as Result;'));
  expect(renamed).not.toEqual(before);
  expect(sourceAllowanceIncreases(before, renamed)).toEqual([]);
  const increased = countInventory(
    sourceFindings(
      file,
      'window.sourceApi as unknown as Result; window.renamedApi as unknown as Result;',
    ),
  );
  expect(sourceAllowanceIncreases(before, increased)).toEqual([
    `${file}: source allowance increased from 1 to 2`,
  ]);
});

it('文档检查验证图片、引用定义、编码路径和 GitHub 锚点', () => {
  const files = new Map([
    [
      'README.md',
      [
        '[ok][ref]',
        '[missing](docs/notes%20here.md#absent)',
        '![missing](assets/lost.png)',
        '<a href="docs/notes%20here.md#manual">HTML</a>',
        '[outside](https://example.invalid)',
        '[ref]: docs/notes%20here.md#中文-1',
      ].join('\n'),
    ],
    ['docs/notes here.md', '## 中文\n\n## 中文\n\n<a id="manual"></a>'],
  ]);
  expect(brokenMarkdownLinks([...files.keys()], ['README.md'], (file) => files.get(file)!)).toEqual(
    ['README.md:2 docs/notes%20here.md#absent', 'README.md:3 assets/lost.png'],
  );
});
