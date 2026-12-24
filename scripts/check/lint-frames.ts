import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const allowed = join(root, 'src/ui/FrameView.tsx');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const path = join(dir, item.name);
    if (item.isDirectory()) return item.name === 'test' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(item.name) && !/\.test\.tsx?$/.test(item.name) ? [path] : [];
  });
}

const problems: string[] = [];
for (const file of sourceFiles(join(root, 'src'))) {
  if (file === allowed) continue;
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(/srcDoc|<iframe\b/g)) {
    const line = source.slice(0, match.index).split('\n').length;
    problems.push(`${relative(root, file)}:${line} 外部网页只能经 ui/FrameView 显示`);
  }
}

if (problems.length) {
  console.error(`内嵌网页检查发现 ${problems.length} 处问题：`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
