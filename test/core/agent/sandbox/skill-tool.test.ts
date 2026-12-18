import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { skillCatalogPrompt } from '../../../../src/core/agent/sandbox/skill-catalog';
import { loadPi } from '../../../../src/core/agent/pi';
import { provideTestHostPorts } from '../../host-mock';

const state = vi.hoisted(() => ({
  scopedFile: vi.fn(),
  disabled: new Set<string>(),
}));

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/delion-skill-tool' } }));
vi.mock('../../../../src/core/capabilities/skills', () => ({
  listGlobalSkills: () => [],
  readDisabledSkillPaths: () => state.disabled,
}));
vi.mock('../../../../src/core/remote/helper', async (original) => ({
  ...(await original<typeof import('../../../../src/core/remote/helper')>()),
  helperSession: () => ({ scopedFile: state.scopedFile }),
}));

import {
  scopedProjectSkills,
  scopedSkillTool,
} from '../../../../src/core/agent/sandbox/skill-tool';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'delion-skill-tool-')));
provideTestHostPorts({
  paths: { userData: () => join(root, 'user'), home: () => join(root, 'home') },
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function writeSkill(directory: string, name: string, description: string, extra = '') {
  const target = join(root, 'project', '.agents', 'skills', directory);
  mkdirSync(target, { recursive: true });
  const path = join(target, 'SKILL.md');
  writeFileSync(
    path,
    `---\nname: ${name}\ndescription: ${description}\n${extra}---\nInstructions for ${name}.\n`,
  );
  return path;
}

it('discovers remote project skills through the helper sandbox', async () => {
  const found = '.agents/skills/alpha/SKILL.md';
  state.scopedFile.mockImplementation(async (_directory, request) => {
    if (request.action === 'find') return { entries: [found, '.agents/skills/beta/SKILL.md'] };
    if (request.path === found)
      return {
        data: Buffer.from(
          '---\nname: alpha\ndescription: Remote alpha\n---\nRemote instructions.\n',
        ).toString('base64'),
      };
    return { data: Buffer.from('---\nname: beta\n---\nMissing description.\n').toString('base64') };
  });
  const skills = await scopedProjectSkills({
    host: '/srv/project',
    remote: { host: 'example.com' },
  });
  expect([...skills.keys()]).toEqual(['alpha']);
  expect(skills.get('alpha')).toMatchObject({
    filePath: `/srv/project/${found}`,
    description: 'Remote alpha',
  });
  expect(state.scopedFile).toHaveBeenCalledWith(
    '/srv/project',
    expect.objectContaining({ action: 'find', path: '.agents/skills' }),
    expect.any(AbortSignal),
  );
});

it('discovers local project skills with Pi rules and skips disabled, duplicate, and oversized entries', async () => {
  writeSkill('alpha', 'alpha', 'Local alpha');
  writeSkill('alpha-copy', 'alpha', 'Duplicate alpha');
  const disabled = writeSkill('disabled', 'disabled', 'Disabled skill');
  writeSkill('hidden', 'hidden', 'Hidden workflow', 'disable-model-invocation: true\n');
  writeSkill('oversized', 'oversized', 'Oversized skill', `padding: ${'x'.repeat(210_000)}\n`);
  state.disabled = new Set([resolve(disabled)]);
  const skills = await scopedProjectSkills({
    host: join(root, 'project'),
  });
  expect([...skills.keys()].sort()).toEqual(['alpha', 'hidden']);
  expect(skills.get('hidden')).toMatchObject({
    filePath: join(root, 'project', '.agents/skills/hidden/SKILL.md'),
    disableModelInvocation: true,
  });
  const result = await scopedSkillTool({ host: join(root, 'project') }, skills).execute(
    'call',
    { name: 'hidden' },
    undefined,
    undefined,
    {} as never,
  );
  expect(result).toMatchObject({ isError: true });
});

it('refuses a project skill disabled after the catalog was built', async () => {
  const path = writeSkill('guarded', 'guarded', 'Guarded workflow');
  const project = { host: join(root, 'project') };
  const catalog = await scopedProjectSkills(project);
  state.disabled = new Set([resolve(path)]);
  const result = await scopedSkillTool(project, catalog).execute(
    'call',
    { name: 'guarded' },
    undefined,
    undefined,
    {} as never,
  );
  expect(result).toMatchObject({
    isError: true,
    content: [{ text: 'The skill does not exist or is disabled.' }],
  });
});

it('searches enabled project skills across pages without leaking manual or disabled entries', async () => {
  const project = { host: join(root, 'project') };
  writeSkill('one', 'one', 'Data validation');
  writeSkill('two', 'two', 'Validate DATA');
  writeSkill('manual', 'manual', 'Data validation', 'disable-model-invocation: true\n');
  const path = writeSkill('disabled', 'disabled', 'Data validation');
  const catalog = await scopedProjectSkills(project);
  state.disabled = new Set([resolve(path)]);
  const tool = scopedSkillTool(project, catalog, catalog);
  const list = async (offset: number) => {
    const result = await tool.execute(
      'list',
      { query: '\uff24\uff41\uff54\uff41 valid', offset, limit: 1 },
      undefined,
      undefined,
      {} as never,
    );
    const [content] = result.content;
    if (content?.type !== 'text') throw new Error('Missing page');
    return JSON.parse(content.text);
  };
  const first = await list(0);
  expect(first.total).toBe(2);
  const second = await list(first.nextOffset);
  expect(second.nextOffset).toBeUndefined();
  expect(
    [first.skills[0].name, second.skills[0].name].sort((a: string, b: string) =>
      a.localeCompare(b),
    ),
  ).toEqual(['one', 'two']);
});

it('bounds skill advertisements at complete entries and leaves omitted workflows searchable', async () => {
  const pi = await loadPi();
  const skills = Array.from({ length: 80 }, (_, i) => ({
    name: 'workflow-' + i,
    description: '\u4e2d\u6587'.repeat(200),
    filePath: '/skill/' + i + '/SKILL.md',
    baseDir: '/skill/' + i,
    sourceInfo: pi.createSyntheticSourceInfo('/skill/' + i, { source: 'user' }),
    disableModelInvocation: i === 0,
  }));
  const prompt = skillCatalogPrompt(skills, pi.formatSkillsForPrompt);
  expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(16 * 1024);
  expect(prompt).not.toContain('workflow-0');
  expect(prompt).toContain('workflow-1');
  expect(prompt).not.toContain('workflow-79');
  const catalog = new Map(skills.map((skill) => [skill.name, skill]));
  const result = await scopedSkillTool(undefined, catalog).execute(
    'find',
    { query: 'workflow-79' },
    undefined,
    undefined,
    {} as never,
  );
  const [content] = result.content;
  if (content?.type !== 'text') throw new Error('Missing result');
  expect(JSON.parse(content.text)).toMatchObject([{ name: 'workflow-79' }]);
});
