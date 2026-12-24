import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';

export const coverageBaselinePath = 'scripts/baselines/coverage.json';
const percentage = z.number().min(0).max(100);
export const coverageBaselineSchema = z
  .object({
    lines: percentage,
    statements: percentage,
    functions: percentage,
    branches: percentage,
  })
  .strict();

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  const root = resolve(import.meta.dirname, '../..');
  const path = join(root, coverageBaselinePath);
  const baseline = coverageBaselineSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  const metric = z.object({ pct: percentage });
  const { total } = z
    .object({
      total: z.object({ lines: metric, statements: metric, functions: metric, branches: metric }),
    })
    .parse(JSON.parse(readFileSync(join(root, 'coverage/coverage-summary.json'), 'utf8')));
  for (const name of coverageBaselineSchema.keyof().options)
    baseline[name] = Math.max(baseline[name], Math.floor(total[name].pct));
  writeFileSync(path, `${JSON.stringify(baseline, null, 2)}\n`);
}
