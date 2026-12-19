import { fitTextPage } from '../result-text';

function statusRank(line: string, paths: readonly string[]) {
  const flags = line.slice(0, 2);
  if (flags === '##') return 0;
  if (['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(flags)) return 1;
  const path = line.slice(3);
  if (
    paths.some(
      (name) => path === name || path.endsWith(' -> ' + name) || path === JSON.stringify(name),
    )
  )
    return 2;
  if (flags === '??') return 5;
  if (flags.startsWith(' ')) return 4;
  return 3;
}

export function fitStatus(status: string, paths: readonly string[], budget: number) {
  if (Buffer.byteLength(status) <= budget) return status;
  const lines = status.trimEnd().split(/\r?\n/);
  const groups = new Map<number, string[]>();
  for (const line of lines) {
    const rank = statusRank(line, paths);
    const group = groups.get(rank);
    if (group) group.push(line);
    else groups.set(rank, [line]);
  }
  const conflicts = groups.get(1)?.length ?? 0;
  const marker = (count: number) =>
    '[Status shortened. ' +
    count +
    ' lines omitted' +
    (conflicts ? ', ' + conflicts + ' conflict paths total' : '') +
    '.]';
  let remaining = budget - Buffer.byteLength(marker(lines.length));
  if (remaining < 20) return fitTextPage('[Status shortened]', 18, budget);
  const selected: string[] = [];
  for (const rank of [0, 1, 2, 3, 4, 5]) {
    for (const line of groups.get(rank) ?? []) {
      const cost = Buffer.byteLength(line) + 1;
      if (cost <= remaining) {
        remaining -= cost;
        selected.push(line);
      }
    }
  }
  const omitted = lines.length - selected.length;
  if (omitted) selected.push(marker(omitted));
  return selected.join('\n');
}
