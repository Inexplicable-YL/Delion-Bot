import { basename, posix, resolve } from 'node:path';
import { repositoryFiles } from './repository-files.ts';

const root = resolve(import.meta.dirname, '..');
const tsxExceptions = new Set(['index.tsx', 'main.tsx']);
const kebab = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const pascal = /^[A-Z][A-Za-z0-9]*$/;

const files = repositoryFiles(root);
const sourceDirectories = new Set<string>();
for (const file of files.filter((file) => file.startsWith('src/')))
  for (
    let directory = posix.dirname(file);
    !sourceDirectories.has(directory);
    directory = posix.dirname(directory)
  )
    sourceDirectories.add(directory);
const violations: string[] = [];
for (const file of files) {
  if (file.endsWith('.mjs') && !file.startsWith('vendor/'))
    violations.push(`${file}：仓库脚本请使用 .ts`);
  if (!/^(src|test|scripts)\//.test(file)) continue;
  const name = basename(file);
  if (!name.endsWith('.ts') && !name.endsWith('.tsx')) continue;
  if (
    file.startsWith('test/') &&
    !file.startsWith('test/architecture/') &&
    /\.test\.tsx?$/.test(file)
  ) {
    const source = 'src' + posix.dirname(file).slice(4);
    if (!sourceDirectories.has(source)) violations.push(`${file}：测试目录应镜像 ${source}`);
  }
  const stem = name
    .replace(/\.(?:ts|tsx)$/, '')
    .replace(/\.(?:d|test|remote\.test|system\.test)$/, '');
  if (name.endsWith('.tsx') && file.startsWith('src/')) {
    if (!tsxExceptions.has(name) && !pascal.test(stem)) {
      violations.push(`${file}：组件文件应使用大驼峰`);
    }
    continue;
  }
  if (!kebab.test(stem)) violations.push(`${file}：应使用小写短横线`);
}

if (violations.length > 0) {
  console.log(`文件名不符合规范 ${violations.length} 处：\n${violations.join('\n')}`);
  process.exit(1);
}
