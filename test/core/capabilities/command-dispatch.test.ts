import { expect, it, vi } from 'vitest';

vi.mock('../../../src/core/capabilities/skills', () => ({
  effectiveDisabledSkills: () => new Set(['todo']),
}));

import { executeDomainCommand } from '../../../src/core/capabilities/command-dispatch';
import { registerCommandDomain } from '../../../src/core/capabilities/commands';
import { todoDomain } from '../../../src/modules/todo/main/agent';
import { resourceDomain } from '../../../src/modules/workspace/main/read-resource';

it('停用的 Skill 对应的命令不出现在 help 中，也不能执行', async () => {
  for (const domain of [todoDomain, resourceDomain]) registerCommandDomain(domain);
  const commands = await executeDomainCommand('help', {});
  expect(commands).toContainEqual(expect.objectContaining({ name: 'read_resource' }));
  expect(commands).not.toContainEqual(expect.objectContaining({ name: 'query_todos' }));
  await expect(executeDomainCommand('query_todos', {})).rejects.toThrow('命令不存在');
});
