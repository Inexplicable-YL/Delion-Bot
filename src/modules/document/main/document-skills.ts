import { t as i18nT } from '../../../core/protocol/i18n';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hostPorts } from '../../../core/ports';
import { builtinSkillsDirectory } from '../../../core/capabilities/skills';
import type { SkillDependency } from '../../../core/protocol/capabilities';

export const DOCUMENT_SKILLS = ['docx', 'pptx', 'xlsx', 'pdf'] as const;
const REVISION = 'c82f95bc9d46711013adb11f692bcd915f559ce0';
const SHA256 = '062674b4487dead9dd9b4a3689129bed7fe967d5e63a688672cbb34f2d8758d8';
let installation: Promise<void> | undefined;
let controller: AbortController | undefined;
let state: SkillDependency = { status: 'missing' };

export function documentSkillsDependency(): SkillDependency {
  if (installation) return { ...state };
  try {
    if (
      DOCUMENT_SKILLS.every(
        (name) =>
          existsSync(join(builtinSkillsDirectory(), name, 'SKILL.md')) &&
          readFileSync(join(builtinSkillsDirectory(), name, 'SOURCE.txt'), 'utf8').includes(
            REVISION,
          ),
      )
    )
      return { status: 'ready' };
  } catch {}
  return state.status === 'error' ? { ...state } : { status: 'missing' };
}

export function cancelDocumentSkillsInstallation(): void {
  controller?.abort();
}

export function installDocumentSkills(): Promise<void> {
  if (installation) return installation;
  if (documentSkillsDependency().status === 'ready') return Promise.resolve();
  controller = new AbortController();
  const signal = controller.signal;
  state = { status: 'installing', phase: i18nT('document.download_document_skills') };
  installation = (async () => {
    const staging = await mkdtemp(join(hostPorts().paths.temp(), 'nisyro-document-skills-'));
    const installed: string[] = [];
    try {
      const response = await hostPorts().network.fetch(
        `https://codeload.github.com/anthropics/skills/tar.gz/${REVISION}`,
        { signal },
      );
      if (!response.ok || !response.body)
        throw new Error(
          i18nT('document.skill_download_failed_http', {
            value0: response.status,
          }),
        );
      const total = Number(response.headers.get('content-length')) || undefined;
      const archive = join(staging, 'skills.tar.gz');
      const file = await open(archive, 'wx');
      const digest = createHash('sha256');
      let received = 0;
      try {
        for await (const chunk of response.body) {
          await file.writeFile(chunk);
          digest.update(chunk);
          received += chunk.length;
          state = {
            status: 'installing',
            phase: i18nT('document.download_document_skills'),
            received,
            total,
          };
        }
      } finally {
        await file.close();
      }
      if (digest.digest('hex') !== SHA256)
        throw new Error(i18nT('document.skill_download_verification_failed'));
      signal.throwIfAborted();
      state = {
        status: 'installing',
        phase: i18nT('document.install_document_editing_skills'),
      };
      const prefix = `skills-${REVISION}`;
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          process.platform === 'win32'
            ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
            : '/usr/bin/tar',
          [
            '-xf',
            archive,
            '-C',
            staging,
            ...DOCUMENT_SKILLS.map((name) => `${prefix}/skills/${name}`),
            `${prefix}/THIRD_PARTY_NOTICES.md`,
          ],

          { windowsHide: true, signal, stdio: 'ignore' },
        );
        child.once('error', reject);
        child.once('close', (code) =>
          code === 0
            ? resolve()
            : reject(new Error(i18nT('document.skill_decompression_failed_please'))),
        );
      });
      for (const name of DOCUMENT_SKILLS) {
        if (existsSync(join(builtinSkillsDirectory(), name)))
          throw new Error(i18nT('document.the_directory_already_exists', { value0: name }));
        if (!existsSync(join(staging, prefix, 'skills', name, 'SKILL.md')))
          throw new Error(i18nT('document.skill_pack_is_missing', { value0: name }));
      }
      await mkdir(builtinSkillsDirectory(), { recursive: true });
      for (const name of DOCUMENT_SKILLS) {
        signal.throwIfAborted();
        const target = join(builtinSkillsDirectory(), name);
        installed.push(target);
        await cp(join(staging, prefix, 'skills', name), target, { recursive: true });
        await cp(
          join(staging, prefix, 'THIRD_PARTY_NOTICES.md'),
          join(target, 'THIRD_PARTY_NOTICES.md'),
        );
        await writeFile(
          join(target, 'SOURCE.txt'),
          `https://github.com/anthropics/skills\nRevision: ${REVISION}\n`,
        );
      }
      signal.throwIfAborted();
      state = { status: 'ready' };
    } catch (error) {
      for (const path of installed) await rm(path, { recursive: true, force: true });
      throw error;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  })()
    .catch((error: unknown) => {
      state = signal.aborted
        ? { status: 'missing' }
        : {
            status: 'error',
            error:
              error instanceof Error ? error.message : i18nT('document.skill_installation_failed'),
          };
      if (!signal.aborted) throw error;
    })
    .finally(() => {
      installation = undefined;
      controller = undefined;
    });
  return installation;
}
