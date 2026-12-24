import { expect, it } from 'vitest';
import { skillCatalogPrompt } from '../../../../src/core/agent/sandbox/skill-catalog';
import { projectionCost } from '../../../../src/core/agent/context/text-cost';
import { loadPi } from '../../../../src/core/agent/pi';
import { provideTestHostPorts } from '../../host-mock';

provideTestHostPorts({});

const skill = (name: string, description: string) => ({
  name,
  description,
  filePath: '/skill/' + name + '/SKILL.md',
  baseDir: '/skill/' + name,
  sourceInfo: { source: 'user', scope: 'user', path: '/skill/' + name } as never,
  disableModelInvocation: false,
});

it('keeps skill names within the catalog budget and points to search for the rest', async () => {
  const pi = await loadPi();
  const skills = Array.from({ length: 60 }, (_, index) =>
    skill('skill-' + index, 'Long guidance '.repeat(120)),
  );
  const prompt = skillCatalogPrompt(skills, pi.formatSkillsForPrompt, 6400);
  expect(prompt).toContain('"skill-0"');
  expect(prompt).not.toContain('"skill-59"');
  expect(prompt).toContain('read_skill');
  expect(projectionCost(prompt)).toBeLessThanOrEqual(128);
});

it('ranks repeated skill loads above a single later load', async () => {
  const pi = await loadPi();
  const timestamp = (value: number) => new Date(value).toISOString();
  const call = (id: string, name: string, at: number) => ({
    type: 'message',
    id: 'call-' + id,
    timestamp: timestamp(at),
    message: {
      role: 'assistant',
      content: [{ type: 'toolCall', id, name: 'read_skill', arguments: { name } }],
      timestamp: at,
      stopReason: 'toolUse',
    },
  });
  const result = (id: string, at: number) => ({
    type: 'message',
    id: 'result-' + id,
    timestamp: timestamp(at),
    message: {
      role: 'toolResult',
      toolCallId: id,
      toolName: 'read_skill',
      content: [{ type: 'text', text: 'ok' }],
      timestamp: at,
      isError: false,
    },
  });
  const branch = [
    call('a1', 'alpha', 1000),
    result('a1', 1001),
    call('a2', 'alpha', 1002),
    result('a2', 1003),
    call('b1', 'beta', 1004),
    result('b1', 1005),
  ] as never;
  const prompt = skillCatalogPrompt(
    [
      skill('gamma', 'Long guidance '.repeat(120)),
      skill('beta', 'Long guidance '.repeat(120)),
      skill('alpha', 'Long guidance '.repeat(120)),
    ],
    pi.formatSkillsForPrompt,
    6400,
    branch,
  );
  expect(prompt.indexOf('"alpha"')).toBeLessThan(prompt.indexOf('"beta"'));
  expect(prompt.indexOf('"beta"')).toBeLessThan(prompt.indexOf('"gamma"'));
});
