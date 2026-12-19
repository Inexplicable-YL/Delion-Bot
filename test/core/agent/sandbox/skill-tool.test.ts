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
  expect(prompt).toContain('workflow-79');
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

it('navigates a long skill by heading and detects edits between pages', async () => {
  const project = { host: join(root, 'project') };
  const path = writeSkill('guide', 'guide', 'Guidance');
  const section = '# Install\r\n~~~\n# Example\n~~~\n## Verify\n' + '😀'.repeat(4000) + '\n';
  writeFileSync(path, '---\nname: guide\ndescription: Guidance\n---\n' + section + '# Other\n');
  const tool = scopedSkillTool(project, await scopedProjectSkills(project));
  const read = (params: object) =>
    tool.execute('guide', { name: 'guide', ...params }, undefined, undefined, {
      model: { contextWindow: 4096 },
    } as never);
  const page = async (params: object) => {
    const [block] = (await read(params)).content;
    if (block?.type !== 'text') throw Error();
    expect(Buffer.byteLength(block.text)).toBeLessThanOrEqual(2048);
    return JSON.parse(block.text);
  };
  const outline = await page({ outline: true });
  expect(outline.headings.map((h: { line: number }) => h.line)).toEqual([5, 9, 11]);
  const request = { section: 5, revision: outline.revision };
  let content = '';
  let offset;
  do {
    const result = await page({ ...request, offset });
    content += result.text;
    offset = result.nextOffset;
  } while (offset);
  expect(content).toBe(section);
  writeFileSync(path, section);
  expect(await read(request)).toMatchObject({ isError: true });
});

it('finds applicable sections and references without following example links', async () => {
  const project = { host: join(root, 'project') };
  const path = writeSkill('guide', 'guide', 'Guide');
  const body = [
    '---',
    'name: guide',
    'description: Guide',
    '---',
    '# Setup',
    'Use [manual](docs/setup(v1).md).',
    '~~~',
    '[example](example.md)',
    '~~~',
    '## Rollback',
    'Restore deployment from a snapshot.',
    '# Tests',
    'Run checks.',
  ].join('\n');
  writeFileSync(path, body);
  const tool = scopedSkillTool(project, await scopedProjectSkills(project));
  const read = async (params: object) => {
    const result = await tool.execute('test', { name: 'guide', ...params }, undefined, undefined, {
      model: { contextWindow: 4096 },
    } as never);
    const block = result.content[0];
    if (block?.type !== 'text') throw Error();
    return JSON.parse(block.text);
  };
  const guide = await read({ view: 'guide', query: 'snapshot' });
  expect(guide.rows).toMatchObject([{ section: 10, under: ['Setup'] }]);
  const links = await read({ view: 'links', revision: guide.revision });
  expect(links.rows).toMatchObject([{ section: 5, target: 'docs/setup(v1).md' }]);
  expect((await read({ section: 10, revision: guide.revision })).text).toContain(
    'Restore deployment',
  );
});
