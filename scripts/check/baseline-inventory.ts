import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

export const inventorySchema = z.record(
  z.string(),
  z.record(z.string().regex(/^[0-9a-f]{64}$/), z.number().int().positive()),
);

export interface Finding {
  file: string;
  line: number;
  rule: string;
  fingerprint: string;
}

export function fingerprintOf(rule: string, tokens: readonly string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([rule, ...tokens]))
    .digest('hex');
}

export function countInventory(findings: readonly Finding[]) {
  const inventory: z.infer<typeof inventorySchema> = {};
  for (const { file, fingerprint } of findings) {
    const counts = (inventory[file] ??= {});
    counts[fingerprint] = (counts[fingerprint] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(inventory).map(([file, counts]) => [
      file,
      Object.fromEntries(
        Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)),
      ),
    ]),
  );
}

const inventoryTotal = (counts: Record<string, number> | undefined) =>
  Object.values(counts ?? {}).reduce((total, count) => total + count, 0);

export function sourceAllowanceIncreases(
  previous: z.infer<typeof inventorySchema>,
  current: z.infer<typeof inventorySchema>,
) {
  return Object.entries(current).flatMap(([file, counts]) => {
    const before = inventoryTotal(previous[file]);
    const after = inventoryTotal(counts);
    return after > before ? [`${file}: source allowance increased from ${before} to ${after}`] : [];
  });
}

export function verifyInventory(
  root: string,
  file: string,
  findings: readonly Finding[],
  prune: boolean,
) {
  const path = join(root, file);
  const remaining = inventorySchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  const added: string[] = [];
  for (const { file, line, rule, fingerprint } of findings) {
    const counts = remaining[file];
    const count = counts?.[fingerprint] ?? 0;
    if (counts && count > 0) counts[fingerprint] = count - 1;
    else added.push(`${file}:${line} ${rule}`);
  }
  if (added.length) throw new Error(`New source findings:\n${added.join('\n')}`);

  const stale = Object.entries(remaining).flatMap(([file, counts]) =>
    Object.entries(counts).flatMap(([fingerprint, count]) =>
      count > 0 ? [`${file} ${fingerprint} (${count})`] : [],
    ),
  );
  if (!stale.length) return;
  if (!prune)
    throw new Error(`Remove stale allowances with pnpm baseline:prune.\n${stale.join('\n')}`);
  writeFileSync(path, `${JSON.stringify(countInventory(findings), null, 2)}\n`);
}
