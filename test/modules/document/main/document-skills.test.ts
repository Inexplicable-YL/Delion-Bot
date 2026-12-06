import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ digest: '', fetch: vi.fn(), directory: '' }));
vi.mock('node:crypto', () => ({ createHash: () => ({ update() {}, digest: () => mocks.digest }) }));
vi.mock('../../../../src/core/capabilities/skills', () => ({
  builtinSkillsDirectory: () => mocks.directory,
}));

let root: string;
let archive: Uint8Array;
let installer: typeof import('../../../../src/modules/document/main/document-skills');

beforeEach(async () => {
  vi.resetModules();
  root = mkdtempSync(join(tmpdir(), 'delion-document-skills-test-'));
  mocks.directory = join(root, 'installed');
  mocks.digest = '062674b4487dead9dd9b4a3689129bed7fe967d5e63a688672cbb34f2d8758d8';
  const prefix = 'skills-c82f95bc9d46711013adb11f692bcd915f559ce0';
  for (const name of ['docx', 'pptx', 'xlsx', 'pdf']) {
    const directory = join(root, prefix, 'skills', name);
    mkdirSync(join(directory, 'scripts'), { recursive: true });
    writeFileSync(join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: office\n---\n`);
    writeFileSync(join(directory, 'LICENSE.txt'), 'license');
    writeFileSync(join(directory, 'scripts', 'resource.bin'), new Uint8Array([0, 128, 255]));
  }
  writeFileSync(join(root, prefix, 'THIRD_PARTY_NOTICES.md'), 'notices');
  const path = join(root, 'fixture.tar.gz');
  execFileSync('tar', ['-czf', path, '-C', root, prefix], { windowsHide: true });
  archive = readFileSync(path);
  mocks.fetch.mockReset().mockImplementation(async () => new Response(new Uint8Array(archive)));
  const { provideTestHostPorts } = await import('../../../core/host-mock');
  provideTestHostPorts({ paths: { temp: () => root }, network: { fetch: mocks.fetch } });
  installer = await import('../../../../src/modules/document/main/document-skills');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it('installs all four complete skills and retains readiness after restart', async () => {
  const first = installer.installDocumentSkills();
  expect(installer.installDocumentSkills()).toBe(first);
  await first;
  for (const name of installer.DOCUMENT_SKILLS) {
    const directory = join(mocks.directory, name);
    expect(readFileSync(join(directory, 'scripts', 'resource.bin'))).toEqual(
      Buffer.from([0, 128, 255]),
    );
    expect(readFileSync(join(directory, 'LICENSE.txt'), 'utf8')).toBe('license');
    expect(readFileSync(join(directory, 'THIRD_PARTY_NOTICES.md'), 'utf8')).toBe('notices');
  }
  vi.resetModules();
  const restarted = await import('../../../../src/modules/document/main/document-skills');
  expect(restarted.documentSkillsDependency().status).toBe('ready');
  await restarted.installDocumentSkills();
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

it('rejects an unverified download and allows a retry', async () => {
  mocks.digest = 'wrong';
  await expect(installer.installDocumentSkills()).rejects.toThrow('校验失败');
  expect(existsSync(mocks.directory)).toBe(false);
  mocks.digest = '062674b4487dead9dd9b4a3689129bed7fe967d5e63a688672cbb34f2d8758d8';
  await installer.installDocumentSkills();
  expect(installer.documentSkillsDependency().status).toBe('ready');
});

it('leaves existing skills intact when a name conflicts', async () => {
  mkdirSync(join(mocks.directory, 'docx'), { recursive: true });
  writeFileSync(join(mocks.directory, 'docx', 'SKILL.md'), 'user content');
  await expect(installer.installDocumentSkills()).rejects.toThrow('目录已存在');
  expect(readFileSync(join(mocks.directory, 'docx', 'SKILL.md'), 'utf8')).toBe('user content');
  expect(existsSync(join(mocks.directory, 'pdf'))).toBe(false);
});

it('cancels without publishing skills and permits installation afterwards', async () => {
  const first = installer.installDocumentSkills();
  installer.cancelDocumentSkillsInstallation();
  await first;
  expect(installer.documentSkillsDependency().status).toBe('missing');
  expect(existsSync(mocks.directory)).toBe(false);
  await installer.installDocumentSkills();
  expect(installer.documentSkillsDependency().status).toBe('ready');
});
