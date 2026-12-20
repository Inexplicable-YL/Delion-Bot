import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const sourceRoot = join(root, 'src');

const modulesRoot = 'src/modules';
const viewEntry = ['contract.ts', 'view/index.ts', 'view/index.tsx'];
const moduleEntry = ['index.ts', 'contract.ts'];

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function specifiersOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const found = [
    ...text.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g),
    ...text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g),
  ];
  return found.map((match) => match[1]!.replace(/\?raw$/, ''));
}

function targetOf(file: string, specifier: string): string | null {
  const path = specifier.startsWith('@/')
    ? join(sourceRoot, 'app/renderer', specifier.slice(2))
    : specifier.startsWith('.')
      ? resolve(dirname(file), specifier)
      : null;
  if (!path) return null;
  for (const candidate of [
    `${path}.ts`,
    `${path}.tsx`,
    join(path, 'index.ts'),
    join(path, 'index.tsx'),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile())
      return relative(root, candidate).replaceAll('\\', '/');
  }
  return null;
}

function violation(importer: string, target: string): string | null {
  if (importer.startsWith('src/app/')) return null;

  if (importer.startsWith('src/core/') && /^src\/(modules|ui|app)\//.test(target)) {
    return 'core 不认识具体业务：在 core/capabilities 开注册表，由模块注册进来';
  }

  if (importer.startsWith('src/ui/') && /^src\/(modules|core|app)\//.test(target)) {
    if (target === 'src/core/protocol/i18n/index.ts') return null;
    return 'ui 是零业务依赖的设计系统：业务组件放在模块的 view/ 里';
  }

  if (!importer.startsWith(`${modulesRoot}/`)) return null;

  const fromView = /^src\/modules\/[^/]+\/view\//.test(importer);
  const owner = importer.slice(modulesRoot.length + 1).split('/')[0];

  if (target.startsWith('src/app/')) {
    return target === 'src/app/module.ts' ? null : '模块只能引用 app/module.ts';
  }

  if (target.startsWith('src/core/') && fromView && !target.startsWith('src/core/protocol/')) {
    return 'view 只能引用 core/protocol';
  }

  if (!target.startsWith(`${modulesRoot}/`)) return null;

  const [other, ...path] = target.slice(modulesRoot.length + 1).split('/');
  const inner = path.join('/');
  if (other === owner) {
    if (fromView)
      return /^(main|data)\//.test(inner)
        ? 'view 不能引用本模块主进程侧：宿主能力经端口注入'
        : null;
    return inner.startsWith('view/') ? '主进程侧不能引用 view：界面只在 renderer 里装配' : null;
  }

  if ((fromView ? viewEntry : moduleEntry).includes(inner)) return null;
  return fromView
    ? '模块之间只通过对方的 contract.ts 或 view/index.ts 引用，view 不能引用对方的 index.ts、main/ 与 view 里的具体文件'
    : '模块之间只通过对方的 index.ts 或 contract.ts 引用，主进程侧不能引用对方的 view';
}

describe('模块边界', () => {
  it('没有跨模块绕过公开出口的引用', () => {
    const violations = sourceFiles(sourceRoot).flatMap((file) => {
      const importer = relative(root, file).replaceAll('\\', '/');
      return specifiersOf(file).flatMap((specifier) => {
        const target = targetOf(file, specifier);
        const message = target && violation(importer, target);
        return message ? [`${importer} → ${specifier}：${message}`] : [];
      });
    });
    expect(violations).toEqual([]);
  });
});
