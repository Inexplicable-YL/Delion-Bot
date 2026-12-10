import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inventorySchema } from './baseline-inventory.ts';
import { coverageBaselinePath, coverageBaselineSchema } from './verify-coverage.ts';

const root = resolve(import.meta.dirname, '..');
const base = process.argv[2] ?? '';
if (!/^[0-9a-f]{40}$/.test(base)) throw new Error('Expected a Git base commit SHA.');

function readPrevious(path: string): unknown {
  const entry = execFileSync('git', ['ls-tree', base, '--', path], {
    cwd: root,
    encoding: 'utf8',
  });
  if (!entry) return undefined;
  return JSON.parse(
    execFileSync('git', ['show', `${base}:${path}`], { cwd: root, encoding: 'utf8' }),
  );
}

const errors: string[] = [];
const sourcePath = 'scripts/baselines/source.json';
const previousSource = readPrevious(sourcePath);
const source = inventorySchema.parse(JSON.parse(readFileSync(join(root, sourcePath), 'utf8')));
if (previousSource !== undefined) {
  const previous = inventorySchema.parse(previousSource);
  for (const [file, counts] of Object.entries(source))
    for (const [fingerprint, count] of Object.entries(counts))
      if (count > (previous[file]?.[fingerprint] ?? 0))
        errors.push(`${file}: source allowance increased for ${fingerprint}`);
}

const priorCoverage = readPrevious(coverageBaselinePath);
const coverage = coverageBaselineSchema.parse(
  JSON.parse(readFileSync(join(root, coverageBaselinePath), 'utf8')),
);
if (priorCoverage !== undefined) {
  const previous = coverageBaselineSchema.parse(priorCoverage);
  for (const metric of coverageBaselineSchema.keyof().options)
    if (coverage[metric] < previous[metric])
      errors.push(
        `Coverage floor for ${metric} fell from ${previous[metric]} to ${coverage[metric]}.`,
      );
}

if (errors.length) throw new Error(errors.join('\n'));
