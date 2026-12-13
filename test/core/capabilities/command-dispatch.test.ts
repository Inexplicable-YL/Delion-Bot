import { expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('../../../src/core/capabilities/skills', () => ({
  effectiveDisabledSkills: () => new Set(['gated']),
}));

import type { CommandDomain } from '../../../src/core/capabilities/commands';
import { executeDomainCommand } from '../../../src/core/capabilities/command-dispatch';
import { registerCommandDomain } from '../../../src/core/capabilities/commands';
import { LocalizedError } from '../../../src/core/errors';
import { resourceDomain } from '../../../src/modules/workspace/main/read-resource';

const gatedDomain = {
  name: 'gated',
  description: 'Gated commands',
  skill: { name: 'gated', files: [] },
  commands: {
    gated_read: {
      effect: 'read',
      description: 'Read gated data',
      schema: z.object({}).strict(),
      execute: () => ({}),
    },
  },
} satisfies CommandDomain;

it('停用的 Skill 对应的命令不出现在 help 中，也不能执行', async () => {
  for (const domain of [gatedDomain, resourceDomain]) registerCommandDomain(domain);
  const commands = await executeDomainCommand('help', {});
  expect(commands).toContainEqual(expect.objectContaining({ name: 'read_resource' }));
  expect(commands).not.toContainEqual(expect.objectContaining({ name: 'gated_read' }));
  await expect(executeDomainCommand('gated_read', {})).rejects.toThrow('Command not found');
});

it('本地化错误把英文交给模型，用户文案保持中文', async () => {
  registerCommandDomain({
    name: 'localized',
    description: 'Localized errors',
    commands: {
      fail: {
        effect: 'read',
        description: 'Fail',
        schema: z.object({}).strict(),
        execute: () => {
          throw new LocalizedError('English reason.', '中文原因');
        },
      },
    },
  });
  await expect(executeDomainCommand('fail', {})).rejects.toThrow('English reason.');
  await expect(executeDomainCommand('fail', {})).rejects.not.toThrow('中文原因');
});
