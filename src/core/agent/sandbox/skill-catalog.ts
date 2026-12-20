import { projectionCost } from '../context/text-cost';
import { branchOperations } from '../context/journal/operations';
import { shortLabel, encodedSize } from '../context/text-navigation';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { Skill, formatSkillsForPrompt } from '@earendil-works/pi-coding-agent';

interface SkillDescription {
  name: string;
  description: string;
  disableModelInvocation?: boolean;
}

const normalize = (value: string) => value.normalize('NFKC').toLowerCase();

export function listSkillCatalog(
  sources: readonly Iterable<SkillDescription>[],
  query: string,
  offset: number,
  limit: number,
  window = Infinity,
) {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  const seen = new Set<string>();
  const matches: { name: string; description: string }[] = [];
  for (const source of sources) {
    for (const { name, description, disableModelInvocation } of source) {
      if (seen.has(name)) continue;
      seen.add(name);
      if (disableModelInvocation) continue;
      if (terms.length) {
        const searchable = normalize(name + ' ' + description);
        if (!terms.every((term) => searchable.includes(term))) continue;
      }
      matches.push({ name, description });
    }
  }
  if (terms.length) {
    const phrase = normalize(query.trim());
    const priority = ({ name }: SkillDescription) => {
      const key = normalize(name);
      if (key === phrase) return 3;
      if (key.startsWith(phrase)) return 2;
      return terms.filter((term) => key.includes(term)).length / (terms.length + 1);
    };
    matches.sort((a, b) => priority(b) - priority(a));
  }
  const skills: typeof matches = [];
  const budget = Math.min(16000, Math.max(2048, Math.floor(window / 2))) - 96;
  let bytes = 0;
  for (const skill of matches.slice(offset, offset + limit)) {
    const item = {
      name: skill.name,
      description: skill.description.slice(0, 1024).replace(/[\uD800-\uDBFF]$/, ''),
    };
    const available = budget - encodedSize({ name: item.name, description: '' }) - 4;
    if (available < 16) throw new Error('Skill name exceeds the catalog budget. Narrow the query.');
    item.description = shortLabel(item.description, available);
    const size = encodedSize(item) + 1;
    if (bytes + size > budget) break;
    skills.push(item);
    bytes += size;
  }
  const nextOffset = offset + skills.length;
  return JSON.stringify(
    offset === 0 && nextOffset === matches.length
      ? skills
      : {
          skills,
          total: matches.length,
          ...(nextOffset < matches.length && { nextOffset }),
        },
  );
}

function recentSkills(branch: readonly SessionEntry[]) {
  const start = branch.findLastIndex(
    (entry) => entry.type === 'context_edit' || entry.type === 'branch_summary',
  );
  const usage = new Map<string, number>();
  let position = 0;
  for (const item of branchOperations(branch.slice(Math.max(start + 1, branch.length - 512)))) {
    if (item.tool !== 'read_skill' || item.status !== 'ok' || item.issue) continue;
    const name = item.args?.name;
    if (typeof name !== 'string') continue;
    usage.set(name, ++position);
  }
  return usage;
}

export function skillCatalogPrompt(
  skills: Skill[],
  format: typeof formatSkillsForPrompt,
  window = Infinity,
  branch: readonly SessionEntry[] = [],
  modelId?: string,
) {
  const visible = skills.filter((skill) => !skill.disableModelInvocation);
  if (!visible.length) return '';
  const budget = Math.min(4096, Math.max(128, Math.floor(window * 0.02)));
  const cost = (value: string) => projectionCost(value, modelId);
  const notice =
    'More enabled skills are available. Use read_skill with a query to search all skill names and descriptions.';
  if (visible.length <= 128) {
    const complete = format(visible, 'indirect').trim();
    if (cost(complete) <= budget) return complete;
  }
  const recent = recentSkills(branch);
  if (recent.size)
    visible.sort((left, right) => (recent.get(right.name) ?? 0) - (recent.get(left.name) ?? 0));
  const heading =
    'Enabled skill names. Search descriptions with read_skill query. Read by exact name.';
  const rows: string[] = [];
  let remaining = budget - cost(heading) - cost(notice) - 2;
  const included: Skill[] = [];
  for (const skill of visible) {
    const name = JSON.stringify(skill.name);
    const size = cost(name) + 1;
    if (size > remaining) continue;
    rows.push(name);
    included.push(skill);
    remaining -= size;
  }
  if (!included.length) return notice;
  const names = rows.slice();
  const described: number[] = [];
  for (const [i, skill] of included.entries()) {
    const slots = included.length - i;
    const allowance = Math.min(remaining - 2, Math.max(16, Math.floor(remaining / slots) - 2));
    if (allowance < 6) break;
    const description = JSON.stringify(shortLabel(skill.description, allowance * 4));
    const size = cost(': ' + description);
    if (size > remaining) continue;
    described.push(i);
    rows[i] += ': ' + description;
    remaining -= size;
  }
  for (;;) {
    const prompt = [heading, ...rows, ...(rows.length < visible.length ? [notice] : [])].join('\n');
    if (cost(prompt) <= budget) return prompt;
    const index = described.pop();
    if (index !== undefined) rows[index] = names[index]!;
    else if (!rows.pop()) return notice;
  }
}
