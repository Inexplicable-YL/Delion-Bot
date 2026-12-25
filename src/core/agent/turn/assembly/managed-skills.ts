import type { SkillOrigin } from '../../../protocol/capabilities';
interface Description {
  name: string;
  description: string;
  disableModelInvocation?: boolean;
}
interface LocalSkill extends Description {
  filePath: string;
}
interface GlobalSkill extends Description {
  path: string;
  enabled: boolean;
  origin: SkillOrigin;
}
export interface SkillSources<S extends LocalSkill, G extends GlobalSkill> {
  project: Iterable<S>;
  mirror: Iterable<S>;
  global: Iterable<G>;
  blocked?: (skill: S) => boolean;
}
type Binding<S extends LocalSkill, G extends GlobalSkill> =
  | { source: 'project' | 'mirror'; skill: S; path: string; blocked: boolean }
  | { source: 'global'; skill: G; path: string; blocked: boolean };
function usableName(value: string) {
  return (
    !!value.trim() &&
    value.length <= 1024 &&
    !Array.from(value).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  );
}
export class ManagedSkills<S extends LocalSkill, G extends GlobalSkill> {
  private readonly byName = new Map<string, Binding<S, G>[]>();
  constructor(sources: SkillSources<S, G>) {
    for (const skill of sources.project)
      this.add({
        source: 'project',
        skill,
        path: skill.filePath,
        blocked: !!sources.blocked?.(skill),
      });
    for (const skill of sources.mirror)
      this.add({ source: 'mirror', skill, path: skill.filePath, blocked: false });
    for (const skill of sources.global)
      if (skill.enabled) this.add({ source: 'global', skill, path: skill.path, blocked: false });
  }
  private add(binding: Binding<S, G>) {
    const name = binding.skill.name;
    if (!usableName(name)) return;
    const prior = this.byName.get(name);
    if (prior) prior.push(binding);
    else this.byName.set(name, [binding]);
  }
  resolve(name: string, requested?: SkillOrigin) {
    const matches = this.byName.get(name);
    if (!matches) return;
    const binding =
      requested === undefined
        ? matches[0]
        : matches.find((candidate) =>
            candidate.source === 'project'
              ? requested === 'project'
              : candidate.source === 'global' && candidate.skill.origin === requested,
          );
    if (!binding || binding.blocked || (!requested && binding.skill.disableModelInvocation)) return;
    return binding;
  }
  *visible() {
    for (const name of this.byName.keys()) {
      const match = this.resolve(name);
      if (match) yield match;
    }
  }
  descriptions() {
    return Array.from(this.visible(), ({ skill }) => ({
      name: skill.name,
      description: skill.description,
    }));
  }
  split() {
    const project: S[] = [];
    const mirror: S[] = [];
    const global: G[] = [];
    for (const match of this.visible()) {
      if (match.source === 'global') global.push(match.skill);
      else if (match.source === 'project') project.push(match.skill);
      else mirror.push(match.skill);
    }
    return { project, mirror, global };
  }
  matches(original: Binding<S, G>, requested?: SkillOrigin) {
    const current = this.resolve(original.skill.name, requested);
    if (!current || current.source !== original.source || current.path !== original.path)
      return false;
    if (
      current.source === 'global' &&
      original.source === 'global' &&
      current.skill.origin !== original.skill.origin
    )
      return false;
    return (
      current.skill.description === original.skill.description &&
      !!current.skill.disableModelInvocation === !!original.skill.disableModelInvocation
    );
  }
}
