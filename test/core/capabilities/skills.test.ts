import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const home = mkdtempSync(join(tmpdir(), 'delion-skills-'));
const projects = mkdtempSync(join(tmpdir(), 'delion-skill-projects-'));
let database: DatabaseSync;
vi.mock('electron', () => ({ app: { getPath: () => home }, shell: {} }));

import { provideTestHostPorts } from '../host-mock';
import { projectsPort } from '../../../src/modules/remotes';
import {
  registerBuiltinSkill,
  registerCommandDomain,
} from '../../../src/core/capabilities/commands';
import { registerDocumentReader } from '../../../src/core/capabilities/documents';
import { scopedSkillTool } from '../../../src/core/agent/sandbox/skill-tool';
import {
  effectiveDisabledSkills,
  listSkills,
  readDisabledSkillPaths,
  readDisabledSkills,
  setSkillEnabled,
} from '../../../src/core/capabilities/skills';

function registerBuiltins(register: typeof registerCommandDomain) {
  for (const name of ['custom', 'document-reading']) {
    const content = `---
name: ${name}
description: ${name} skill
---
`;
    register({
      name,
      description: name,
      skill: { name, files: [{ path: 'SKILL.md', content }] },
      commands: {},
    });
  }
}
registerBuiltins(registerCommandDomain);
registerDocumentReader({
  skill: 'document-reading',
  dependency: () => ({ status: 'missing' }),
  verify: async () => {},
  prepare: async () => {
    throw new Error('用例不准备文档');
  },
});

function writeSkill(dir: string, name: string) {
  const path = join(dir, name, 'SKILL.md');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `---\nname: ${name}\ndescription: ${name} skill\n---\n\nbody\n`);
  return path;
}

function addProject(id: string, name: string) {
  const path = join(projects, name);
  mkdirSync(path, { recursive: true });
  database
    .prepare(
      "INSERT INTO workspace_entries (id, name, kind, local_path, remote_id) VALUES (?, ?, 'project', ?, NULL)",
    )
    .run(id, name, path);
  return path;
}

const byName = async (name: string) => (await listSkills()).filter((skill) => skill.name === name);

beforeEach(() => {
  provideTestHostPorts({
    paths: { userData: () => home, home: () => home },
    database: () => database as never,
    projects: projectsPort,
  });
  database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE workspace_entries (id TEXT PRIMARY KEY, name TEXT, kind TEXT, local_path TEXT, remote_id TEXT);
  `);
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(projects, { recursive: true, force: true });
});

it('writes the document skill but excludes it until its MinerU token is configured', async () => {
  const [document] = await byName('document-reading');
  expect(document).toMatchObject({ enabled: false, dependency: { status: 'missing' } });
  expect(effectiveDisabledSkills().has('document-reading')).toBe(true);
  await expect(setSkillEnabled(document!.id, true)).rejects.toThrow('MinerU Token');
  expect((await byName('document-reading'))[0]?.enabled).toBe(false);
});

it('discovers installed standalone skills as builtin and preserves their resources', async () => {
  registerBuiltinSkill({ name: 'docx', files: [] });
  expect(await byName('docx')).toEqual([]);
  const path = writeSkill(join(home, '.delion-bot', 'skills'), 'docx');
  const resource = join(dirname(path), 'reference.txt');
  writeFileSync(resource, 'upstream resource');
  const [skill] = await byName('docx');
  expect(skill).toMatchObject({ origin: 'builtin', enabled: true });
  await setSkillEnabled(skill!.id, false);
  expect((await byName('docx'))[0]?.enabled).toBe(false);
  expect(readFileSync(resource, 'utf8')).toBe('upstream resource');
});

it('受限技能按已启用的名称读取，并隐藏目录路径', async () => {
  const tool = scopedSkillTool();
  const execute = (name?: string) =>
    tool.execute('call', { name }, undefined, undefined, {} as never);
  const listed = JSON.stringify(await execute());
  expect(listed).toContain('custom');
  expect(listed).not.toContain('document-reading');
  expect(listed).not.toContain('SKILL.md');
  expect(await execute('custom')).toMatchObject({
    content: [{ text: expect.stringContaining('custom skill') }],
  });
  expect(await execute(join(home, 'SKILL.md'))).toMatchObject({ isError: true });
});

it('opens a manual-only global skill only while explicitly selected', async () => {
  const path = join(home, '.delion-bot', 'skills', 'manual-only', 'SKILL.md');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    '---\nname: manual-only\ndescription: Only when the user asks\ndisable-model-invocation: true\n---\nInstructions.\n',
  );
  const selected = new Map<string, 'user'>();
  const tool = scopedSkillTool(undefined, undefined, undefined, selected);
  const execute = (name?: string) =>
    tool.execute('call', { name }, undefined, undefined, {} as never);
  selected.set('manual-only', 'user');
  expect(JSON.stringify(await execute())).not.toContain('manual-only');
  expect(await execute('manual-only')).toMatchObject({
    content: [{ text: readFileSync(path, 'utf8') }],
  });
  selected.clear();
  expect(await execute('manual-only')).toMatchObject({ isError: true });
});

it('still honors disable-model-invocation when the skill frontmatter starts with a BOM', async () => {
  const path = join(home, '.delion-bot', 'skills', 'bom-only', 'SKILL.md');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    '\uFEFF---\nname: bom-only\ndescription: Hidden workflow\ndisable-model-invocation: true\n---\nInstructions.\n',
  );
  const tool = scopedSkillTool();
  const execute = (name?: string) =>
    tool.execute('call', { name }, undefined, undefined, {} as never);
  expect(JSON.stringify(await execute())).not.toContain('bom-only');
  expect(await execute('bom-only')).toMatchObject({ isError: true });
});

describe('分组', () => {
  it('按项目列出 .agents/skills，同名 Skill 各自开关、不碰全局名单', async () => {
    const alpha = addProject('p-alpha', 'alpha');
    const beta = addProject('p-beta', 'beta');
    const alphaLint = writeSkill(join(alpha, '.agents', 'skills'), 'lint');
    writeSkill(join(beta, '.agents', 'skills'), 'lint');
    writeSkill(join(beta, '.agents', 'skills'), 'deploy');
    writeSkill(join(beta, '.pi', 'skills'), 'legacy');
    writeSkill(join(beta, '.agent', 'skills'), 'typo');

    const skills = await listSkills();
    const lint = skills.filter((skill) => skill.name === 'lint');
    expect(lint.map((skill) => [skill.origin, skill.group?.label])).toEqual([
      ['project', 'alpha'],
      ['project', 'beta'],
    ]);
    expect(skills.find((skill) => skill.name === 'deploy')?.group).toEqual({
      id: 'p-beta',
      label: 'beta',
    });
    expect(skills.some((skill) => skill.name === 'legacy' || skill.name === 'typo')).toBe(false);
    expect(
      (await listSkills('p-alpha'))
        .filter(({ origin }) => origin === 'project')
        .map(({ name }) => name),
    ).toEqual(['lint']);

    await setSkillEnabled(lint[0]!.id, false);
    const after = await byName('lint');
    expect(after.map((skill) => skill.enabled)).toEqual([false, true]);
    expect([...readDisabledSkillPaths()]).toEqual([alphaLint]);
    expect(readDisabledSkills().has('lint')).toBe(false);
  });

  it('只认清单里的 id，不接受任意路径', async () => {
    await expect(setSkillEnabled(join(home, 'elsewhere', 'SKILL.md'), false)).rejects.toThrow(
      'Skill 不存在',
    );
  });
});

it('restores user-edited builtin skills to the bundled version', async () => {
  const path = join(home, '.delion-bot', 'skills', 'custom', 'SKILL.md');
  const bundled = readFileSync(path, 'utf8');
  writeFileSync(path, `${bundled}\n用户补充的指引\n`);
  vi.resetModules();
  const { provideTestHostPorts: provideAfterReset } = await import('../host-mock');
  provideAfterReset({
    paths: { userData: () => home, home: () => home },
    database: () => database as never,
    projects: projectsPort,
  });
  registerBuiltins((await import('../../../src/core/capabilities/commands')).registerCommandDomain);
  (await import('../../../src/core/capabilities/skills')).ensureBuiltinSkills();
  expect(readFileSync(path, 'utf8')).toBe(bundled);
});
