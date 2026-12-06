import type { SkillView } from '../../../../core/protocol/capabilities';

export type SkillOption = Pick<SkillView, 'name' | 'origin'>;

export function skillPrompt(name: string): string {
  return `请使用 ${name} 技能。`;
}

export function matchSkillPrompts(text: string, skills?: readonly SkillOption[]) {
  if (skills && !skills.length) return [];
  return Array.from(text.matchAll(/请使用 (\S+) 技能。/g)).flatMap((match) => {
    const skill = skills
      ? skills.find(({ name }) => name === match[1])
      : { name: match[1]!, origin: 'user' as const };
    return skill ? [{ from: match.index, to: match.index + match[0].length, skill }] : [];
  });
}
