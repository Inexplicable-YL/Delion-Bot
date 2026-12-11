import type { SkillView } from '../../../../core/protocol/capabilities';

export type SkillOption = Pick<SkillView, 'name' | 'origin'>;

export function visibleComposerSkills(skills: SkillView[] | undefined, projectId: string | null) {
  const visible = new Map<string, SkillView>();
  for (const skill of skills ?? []) {
    if (skill.enabled && (!skill.group || skill.group.id === projectId))
      visible.set(skill.name, skill);
  }
  return [...visible.values()];
}
