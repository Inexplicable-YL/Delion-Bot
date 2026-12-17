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
  const skills: typeof matches = [];
  let bytes = 0;
  for (const skill of matches.slice(offset, offset + limit)) {
    const item = {
      name: skill.name,
      description: skill.description.slice(0, 1024).replace(/[\uD800-\uDBFF]$/, ''),
    };
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (skills.length && bytes + size > 16000) break;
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

export function skillCatalogPrompt(skills: Skill[], format: typeof formatSkillsForPrompt) {
  const visible = skills.filter((skill) => !skill.disableModelInvocation);
  if (!visible.length) return '';
  const budget = 16 * 1024;
  const notice =
    'More enabled skills are available. Use read_skill with a query to search all skill names and descriptions.';
  if (visible.length <= 128) {
    const complete = format(visible, 'indirect').trim();
    if (Buffer.byteLength(complete) <= budget) return complete;
  }
  let low = 0;
  let high = Math.min(visible.length - 1, 128);
  let prompt = notice;
  while (low < high) {
    const count = Math.ceil((low + high) / 2);
    const page = format(visible.slice(0, count), 'indirect').trim();
    const candidate = page + '\n\n' + notice;
    if (Buffer.byteLength(candidate) > budget) high = count - 1;
    else {
      prompt = candidate;
      low = count;
    }
  }
  return prompt;
}
