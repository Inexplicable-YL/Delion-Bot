import { expect, it } from 'vitest';
import { ManagedSkills } from '../../../../../src/core/agent/turn/assembly/managed-skills';
const project = {
  disableModelInvocation: false,
  name: 'report',
  filePath: 'project',
  description: 'project',
};
const mirror = { ...project, filePath: 'remote', description: 'remote' };
const global = {
  name: 'report',
  description: 'user',
  origin: 'user' as const,
  enabled: true,
  path: 'user',
};
it('resolves the same binding for the prompt, search and exact reads', () => {
  const directory = new ManagedSkills({ project: [project], mirror: [mirror], global: [global] });
  expect(directory.descriptions()).toEqual([{ name: 'report', description: 'project' }]);
  expect(directory.resolve('report')?.path).toBe('project');
  expect(directory.split()).toEqual({ project: [project], mirror: [], global: [] });
});
it('reserves a hidden project name without silently falling through to another source', () => {
  const directory = new ManagedSkills({
    project: [{ ...project, disableModelInvocation: true }],
    mirror: [mirror],
    global: [global],
  });
  expect(directory.descriptions()).toEqual([]);
  expect(directory.resolve('report')).toBeUndefined();
  expect(directory.resolve('report', 'project')?.path).toBe('project');
});
it('invalidates reads if a different source won the name or a permission changed', () => {
  const directory = new ManagedSkills({ project: [], mirror: [mirror], global: [global] });
  const entry = directory.resolve('report')!;
  const changed = new ManagedSkills({ project: [project], mirror: [mirror], global: [global] });
  expect(changed.matches(entry)).toBe(false);
  const disabled = new ManagedSkills({
    project: [project],
    mirror: [mirror],
    global: [global],
    blocked: () => true,
  });
  expect(disabled.resolve('report', 'project')).toBeUndefined();
  expect(disabled.resolve('report')).toBeUndefined();
});
