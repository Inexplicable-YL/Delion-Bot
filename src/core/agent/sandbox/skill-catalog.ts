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
  let bytes = 0;
  for (const skill of matches.slice(offset, offset + limit)) {
    const item = {
      name: skill.name,
      description: skill.description.slice(0, 1024).replace(/[\uD800-\uDBFF]$/, ''),
    };
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (skills.length && bytes + size > Math.min(16000, Math.max(2048, window / 2))) break;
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

export function skillCatalogPrompt(
  skills: Skill[],
  format: typeof formatSkillsForPrompt,
  window = Infinity,
) {
  const visible = skills.filter((skill) => !skill.disableModelInvocation);
  if (!visible.length) return '';
  const budget = Math.min(16 * 1024, Math.max(512, Math.floor(window * 0.08)));
  const notice =
    'More enabled skills are available. Use read_skill with a query to search all skill names and descriptions.';
  if (visible.length <= 128) {
    const complete = format(visible, 'indirect').trim();
    if (Buffer.byteLength(complete) <= budget) return complete;
  }
  const heading =
    'Enabled skill names. Search descriptions with read_skill query. Read by exact name.';
  const rows: string[] = [];
  let remaining = budget - Buffer.byteLength(heading) - Buffer.byteLength(notice) - 8;
  const included: Skill[] = [];
  for (const skill of visible) {
    const name = JSON.stringify(skill.name);
    const cost = Buffer.byteLength(name) + 2;
    if (cost > remaining) continue;
    rows.push(name);
    included.push(skill);
    remaining -= cost;
  }
  if (!included.length) return notice;
  for (const [i, skill] of included.entries()) {
    const description = JSON.stringify(skill.description);
    const cost = Buffer.byteLength(description) + 2;
    if (cost > remaining) continue;
    rows[i] += ': ' + description;
    remaining -= cost;
  }
  return [heading, ...rows, ...(included.length < visible.length ? [notice] : [])].join('\n');
}
