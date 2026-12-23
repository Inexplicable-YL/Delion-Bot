import { parse } from '@babel/parser';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const reference = resolve(
  process.argv.slice(2).find((arg) => !arg.startsWith('--')) ?? '../minimax-code',
);

type Count = { physical: number; code: number };

function count(file: string): Count {
  const source = readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trimEnd();
  const comments = parse(source, { sourceType: 'module', plugins: ['typescript'] }).comments ?? [];
  let code = source;
  for (const { start, end } of comments.reverse()) {
    code = code.slice(0, start) + source.slice(start, end).replace(/[^\n]/g, ' ') + code.slice(end);
  }
  const result = {
    physical: source.split('\n').length,
    code: code.split('\n').filter((line) => line.trim()).length,
  };
  if (process.argv.includes('--files')) console.log(file, result);
  return result;
}

function total(items: Count[]) {
  return items.reduce(
    (sum, item) => ({ physical: sum.physical + item.physical, code: sum.code + item.code }),
    { physical: 0, code: 0 },
  );
}

function directory(path: string, prefix = '') {
  const files = readdirSync(path, { recursive: true, encoding: 'utf8' }).filter(
    (file) =>
      file.startsWith(prefix) &&
      file.endsWith('.ts') &&
      !/(?:^|[\\/])(?:__tests__|tests?|fixtures)[\\/]/i.test(file) &&
      !/\.(?:d|test|spec)\.ts$/i.test(file),
  );
  if (!files.length) throw new Error('Missing source files in ' + path);
  return total(files.sort().map((file) => count(join(path, file))));
}

const local = {
  runtime: directory('src/core/agent/hooks'),
  schemas: directory('src/core/protocol', 'hook-'),
};
const comparison = {
  runtime: directory(join(reference, 'packages/agent-modules/plugin-hooks/src')),
  tools: count(
    join(reference, 'packages/harness/src/agent-host/execution/plugin-hook-tool-lifecycle.ts'),
  ),
  configuration: directory(join(reference, 'packages/local-runtime-v2/src/service/hook-config')),
};
console.log({
  local,
  comparison,
  localTotal: total(Object.values(local)),
  referenceTotal: total(Object.values(comparison)),
});
