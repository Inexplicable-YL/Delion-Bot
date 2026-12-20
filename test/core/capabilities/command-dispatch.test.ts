import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { hostPorts } from '../../../src/core/ports';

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

it('filters paged help before ranking and supports exact nested parameter selection', async () => {
  const read = vi.fn();
  registerCommandDomain({
    name: 'documents',
    description: 'Text',
    commands: {
      document_read: {
        description: 'View',
        effect: 'read',
        schema: z.object({ title: z.string().min(2) }),
        execute: read,
      },
      document_write: {
        description: 'Save',
        effect: 'write',
        schema: z.object({ title: z.string() }),
        execute: vi.fn(),
      },
    },
  });
  const page = await executeDomainCommand(
    'help',
    { domain: 'documents', query: 'title' },
    (command) => command.effect === 'read',
  );
  expect(page).toMatchObject({ items: [{ name: 'document_read', required: ['title'] }], total: 1 });
  expect(
    await executeDomainCommand('help', {
      command: 'document_read',
      view: 'schema',
      pointer: '/properties/title',
    }),
  ).toMatchObject({ definition: { type: 'string', minLength: 2 } });
  expect(read).not.toHaveBeenCalled();
});

it('pages the same command schema differently when only the model vocabulary changes', async () => {
  const description = '\u4e0a\u4e0b\u6587\u7ba1\u7406'.repeat(135);
  registerCommandDomain({
    name: 'catalog',
    description: 'Catalog',
    commands: {
      catalog_lookup: {
        description: 'Lookup',
        effect: 'read',
        schema: z.object({ key: z.string().describe(description) }),
        execute: vi.fn(),
      },
    },
  });
  const input = { command: 'catalog_lookup', view: 'schema', pointer: '/properties/key' };
  const page = async (id: string) => {
    const { tokenizer } = hostPorts();
    await tokenizer.prepare(id);
    const result = await executeDomainCommand('help', input, undefined, undefined, {
      id,
      contextWindow: 6144,
    });
    expect(tokenizer.counter(id)!.count(JSON.stringify(result))).toBeLessThanOrEqual(512);
    return result;
  };
  expect(await page('gpt-4o')).toMatchObject({ definition: { description } });
  expect(await page('gpt-4')).toMatchObject({ truncated: true, nextOffset: expect.any(Number) });
});
