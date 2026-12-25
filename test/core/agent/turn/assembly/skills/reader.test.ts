import { it, expect } from 'vitest';
import {
  clearSelections,
  selectSkills,
} from '../../../../../../src/core/agent/turn/assembly/skills/selection';
import { readManagedSkill } from '../../../../../../src/core/agent/turn/assembly/skills/reader';
import type { SkillOrigin } from '../../../../../../src/core/protocol/capabilities';
const token = (origin: SkillOrigin) => ({
  at: 0,
  token: { kind: 'skill' as const, name: 'manual', origin },
});
function fixture() {
  const selected = new Map<string, SkillOrigin>();
  const entry = {
    source: 'project' as const,
    skill: { name: 'manual', description: 'skill' },
    path: 'workspace',
    blocked: false,
  };
  return {
    name: 'manual',
    selected,
    resolve: () => entry,
    read: async () => '---\nname: manual\n---\nprivate',
    parse: async () => ({ name: 'manual' }),
  };
}
it('revokes a read even when the same selection returns before the file resolves', async () => {
  const input = fixture();
  selectSkills(input.selected, [token('project')]);
  const hold = Promise.withResolvers<string>();
  const pending = readManagedSkill({ ...input, read: () => hold.promise });
  clearSelections(input.selected);
  selectSkills(input.selected, [token('project')]);
  expect(await pending).toHaveProperty('error');
  hold.resolve('late');
  expect(await readManagedSkill(input)).toHaveProperty('body');
});
it('detects a manual-only change on disk and conflicting explicit origins', async () => {
  const input = fixture();
  const guarded = { ...input, parse: async () => ({ 'disable-model-invocation': true }) };
  expect(await readManagedSkill(guarded)).toHaveProperty('error');
  selectSkills(input.selected, [token('project'), token('user')]);
  expect(await readManagedSkill(input)).toHaveProperty('error');
  selectSkills(input.selected, [token('project')]);
  expect(await readManagedSkill(guarded)).toHaveProperty('body');
});
