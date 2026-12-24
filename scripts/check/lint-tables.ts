import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '../..');

function ownerOf(file: string): string {
  const [area, name] = relative(join(root, 'src'), file).split(sep);
  return area === 'modules' ? name! : area!;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const path = join(dir, item.name);
    if (item.isDirectory()) return item.name === 'test' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(item.name) && !/\.test\.tsx?$/.test(item.name) ? [path] : [];
  });
}

const declaresSchema = (file: string) =>
  file.endsWith(`${sep}data${sep}schema.ts`) || file === join(root, 'src/app/main/database.ts');

const files = sourceFiles(join(root, 'src'));
const problems: string[] = [];
const tableOwners = new Map<string, string>();
const settingKeys = new Map<string, Set<string>>();
const addSettingKey = (key: string, owner: string) => {
  const owners = settingKeys.get(key) ?? new Set<string>();
  owners.add(owner);
  settingKeys.set(key, owners);
};

for (const file of files) {
  const source = readFileSync(file, 'utf8');
  const shown = relative(root, file);
  const owner = ownerOf(file);
  const lineOf = (index: number) => source.slice(0, index).split('\n').length;
  for (const match of source.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)) {
    if (!declaresSchema(file)) {
      problems.push(
        `${shown}:${lineOf(match.index)} 建表语句只写在 data/schema.ts 或 app/main/database.ts`,
      );
      continue;
    }
    const table = match[1]!;
    const previous = tableOwners.get(table);
    if (previous && previous !== owner)
      problems.push(
        `${shown}:${lineOf(match.index)} 表 ${table} 同时由 ${previous} 与 ${owner} 创建`,
      );
    tableOwners.set(table, owner);
  }
  for (const match of source.matchAll(/(?:read|write)Setting\(\s*'([^']+)'/g))
    addSettingKey(match[1]!, owner);
  for (const match of source.matchAll(/VALUES\s*\(\s*'([a-z][\w-]*)'/g))
    if (source.slice(Math.max(0, match.index - 200), match.index).includes('workspace_settings'))
      addSettingKey(match[1]!, owner);
}

for (const [key, owners] of settingKeys)
  if (owners.size > 1)
    problems.push(
      `workspace_settings 的键 ${key} 被 ${[...owners].join('、')} 同时读写，请改由一方提供函数`,
    );

if (problems.length) {
  console.error(`数据表归属检查发现 ${problems.length} 处问题：`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
