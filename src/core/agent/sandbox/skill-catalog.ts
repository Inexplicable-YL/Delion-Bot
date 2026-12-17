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
