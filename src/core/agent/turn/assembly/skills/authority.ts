import type { SkillOrigin } from '../../../../protocol/capabilities';
import { fingerprint } from '../identity';
interface SkillFields {
  name: string;
  description: string;
  disableModelInvocation?: boolean;
  origin?: SkillOrigin;
}
export interface SkillBinding {
  source: 'project' | 'mirror' | 'global';
  skill: SkillFields;
  path: string;
  blocked: boolean;
}
export function bindingStamp(binding: SkillBinding) {
  const { skill, source, path, blocked } = binding;
  return fingerprint([
    source,
    path,
    blocked,
    skill.name,
    skill.description,
    skill.origin,
    !!skill.disableModelInvocation,
  ]);
}
export function skillRevision(binding: SkillBinding, origin?: SkillOrigin) {
  return fingerprint([bindingStamp(binding), origin ?? 'model']);
}
export function supportsInvocation(binding: SkillBinding, requested: SkillOrigin | undefined) {
  if (binding.blocked || !binding.path || binding.path.includes('\u0000')) return false;
  if (requested === undefined) return !binding.skill.disableModelInvocation;
  if (binding.source === 'project') return requested === 'project';
  if (binding.source === 'global') return requested === binding.skill.origin;
  return false;
}
export function verifyFrontmatter(value: unknown, binding: SkillBinding, origin?: SkillOrigin) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const name = 'name' in value ? value.name : undefined;
  if (name !== undefined && (typeof name !== 'string' || name.trim() !== binding.skill.name))
    return false;
  if ('disable-model-invocation' in value) {
    const manual = value['disable-model-invocation'];
    if (typeof manual !== 'boolean') return false;
    if (manual && !origin) return false;
  }
  return supportsInvocation(binding, origin);
}
export function validateSkillRequest(input: {
  name?: string;
  query?: string;
  offset?: number;
  limit?: number;
  revision?: string;
  section?: number;
}) {
  if (
    input.name !== undefined &&
    (!input.name.trim() || input.name.length > 1024 || /[\p{Cc}\p{Bidi_Control}]/u.test(input.name))
  )
    return 'Invalid skill name.';
  if (input.query !== undefined && input.query.length > 4096)
    return 'Narrow the skill search query.';
  if (input.offset !== undefined && (!Number.isSafeInteger(input.offset) || input.offset < 0))
    return 'Invalid skill page offset.';
  if (
    input.limit !== undefined &&
    (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100)
  )
    return 'Invalid skill page size.';
  if (input.section !== undefined && (!Number.isSafeInteger(input.section) || input.section < 1))
    return 'Invalid skill section.';
  if (input.revision !== undefined && !/^[0-9a-f]{16}$/.test(input.revision))
    return 'Skill changed. Read again without a revision or offset.';
}
