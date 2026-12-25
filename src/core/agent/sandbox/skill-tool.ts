import { readManagedSkill } from '../turn/assembly/skills/reader';
import { validateSkillRequest } from '../turn/assembly/skills/authority';
import { ManagedSkills } from '../turn/assembly/managed-skills';
import { readSkillFile, skillSizeLimit as maxSkillBytes } from '../turn/assembly/skill-read';
import { skillPage, type SkillRequest } from './skill-pages';
import { realpathSync, statSync } from 'node:fs';

import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import type { Skill, SkillFrontmatter, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { discoverProjectSkills } from '../../capabilities/discovery';
import { listGlobalSkills, readDisabledSkillPaths } from '../../capabilities/skills';
import type { SkillOrigin } from '../../protocol/capabilities';
import { loadPi } from '../pi';
import type { ScopedDirectory } from './mode';
import { listSkillCatalog } from './skill-catalog';
import { inspectCommandPath } from './scoped-files';

async function localProjectSkills(project: ScopedDirectory, cancellation?: AbortSignal) {
  const skills = new Map<string, Skill>();
  const { createSyntheticSourceInfo } = await loadPi();
  const disabled = readDisabledSkillPaths();
  const host = realpathSync(project.host);
  for (const discovered of await discoverProjectSkills(project.host)) {
    if (cancellation?.aborted) break;
    let file: string;
    let stats: ReturnType<typeof statSync>;
    try {
      file = realpathSync(discovered.path);
      stats = statSync(file);
    } catch {
      continue;
    }
    const key = relative(host, file);
    if (
      !key ||
      key === '..' ||
      key.startsWith(`..${sep}`) ||
      isAbsolute(key) ||
      disabled.has(resolve(file)) ||
      !stats.isFile() ||
      stats.size > maxSkillBytes ||
      skills.has(discovered.name)
    )
      continue;
    skills.set(discovered.name, {
      name: discovered.name,
      description: discovered.description.trim().slice(0, 1024),
      filePath: file,
      baseDir: posix.dirname(file.replaceAll('\\', '/')),
      sourceInfo: createSyntheticSourceInfo(file, { source: 'project', scope: 'project' }),
      disableModelInvocation: discovered.disableModelInvocation,
    });
  }
  return skills;
}

export async function scopedProjectSkills(project: ScopedDirectory, cancellation?: AbortSignal) {
  if (!project.remote) return localProjectSkills(project, cancellation);
  const timeout = AbortSignal.timeout(10_000);
  const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
  const { entries } = await inspectCommandPath(
    [project],
    posix.join(project.host, '.agents/skills'),
    { action: 'find', pattern: 'SKILL.md', filesOnly: true, skipHidden: true },
    signal,
  );
  const skills = new Map<string, Skill>();
  if (!entries?.length) return skills;
  const { parseFrontmatter, createSyntheticSourceInfo } = await loadPi();
  for (const key of entries) {
    if (signal.aborted) break;
    const filePath = posix.join(project.host, key);
    let frontmatter: SkillFrontmatter;
    try {
      const { data } = await inspectCommandPath(
        [project],
        filePath,
        { action: 'read', limit: maxSkillBytes },
        signal,
      );
      if (!data) continue;
      ({ frontmatter } = parseFrontmatter<SkillFrontmatter>(
        Buffer.from(data, 'base64').toString('utf8'),
      ));
    } catch {
      continue;
    }
    const { name, description } = frontmatter;
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      typeof description !== 'string' ||
      !description.trim()
    )
      continue;
    if (!skills.has(name))
      skills.set(name, {
        name,
        description: description.trim().slice(0, 1024),
        filePath,
        baseDir: posix.dirname(filePath),
        sourceInfo: createSyntheticSourceInfo(filePath, { source: 'project', scope: 'project' }),
        disableModelInvocation: frontmatter['disable-model-invocation'] === true,
      });
  }
  return skills;
}

export function scopedSkillTool(
  project?: ScopedDirectory,
  projectSkills?: Awaited<ReturnType<typeof scopedProjectSkills>>,
  mirroredSkills: ReadonlyMap<string, Skill> = new Map(),
  selectedSkills: ReadonlyMap<string, SkillOrigin> = new Map(),
): ToolDefinition {
  return {
    name: 'read_skill',
    label: 'Read skill',
    description:
      'List enabled skills (query filters names and descriptions). Pass name to read instructions, optionally outline=true for headings, section=heading line for a subtree or query for literal passages. Repeat with nextOffset as offset and revision when returned. Read applicable instructions before acting. Skills grant no permissions.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        view: {
          type: 'string',
          enum: ['guide', 'links', 'passages'],
          description:
            'With name, browse section previews, list Markdown references or rank passages by query.',
        },
        outline: { type: 'boolean' },
        section: { type: 'integer', minimum: 1 },
        revision: { type: 'string' },
        query: { type: 'string' },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
    } as ToolDefinition['parameters'],
    async execute(_id, request: SkillRequest, signal, _update, context) {
      const { name, query = '', offset = 0, limit = 50 } = request;
      const instructions = (body: string, authority: string) => {
        try {
          const { text, details } = skillPage(
            body,
            request,
            context.model?.contextWindow ?? 65536,
            authority,
          );
          return { content: [{ type: 'text' as const, text }], details };
        } catch (error) {
          return text(error instanceof Error ? error.message : 'Invalid skill page.', true);
        }
      };
      const text = (value: string, isError = false) => ({
        content: [{ type: 'text' as const, text: value }],
        details: undefined,
        ...(isError && { isError: true }),
      });
      try {
        signal?.throwIfAborted();
        const error = validateSkillRequest(request);
        if (error) return text(error, true);
        const catalog =
          projectSkills ?? (project ? await scopedProjectSkills(project, signal) : undefined);
        signal?.throwIfAborted();
        const snapshot = () => {
          const disabled = project && !project.remote ? readDisabledSkillPaths() : undefined;
          return new ManagedSkills({
            project: catalog?.values() ?? [],
            mirror: mirroredSkills.values(),
            global: listGlobalSkills(),
            blocked: (skill) => !!disabled?.has(resolve(skill.filePath)),
          });
        };
        const directory = snapshot();
        if (!name) {
          if (request.view || request.section !== undefined || request.outline || request.revision)
            return text('Provide a skill name.', true);
          return text(
            listSkillCatalog(
              [directory.descriptions()],
              query,
              offset,
              limit,
              context.model?.contextWindow,
            ),
          );
        }
        const result = await readManagedSkill({
          name,
          selected: selectedSkills,
          signal,
          resolve: (name, origin) => snapshot().resolve(name, origin),
          parse: async (body) =>
            (await loadPi()).parseFrontmatter<SkillFrontmatter>(body).frontmatter,
          read: async (entry, cancellation) => {
            if (entry.source !== 'project') return readSkillFile(entry.path, cancellation);
            if (!project) return;
            const result = await inspectCommandPath(
              [project],
              entry.path,
              { action: 'read', limit: maxSkillBytes + 1 },
              cancellation,
            );
            if (result.error || result.limited || result.nextByteOffset) return;
            const bytes = Buffer.from(result.data ?? '', 'base64');
            if (bytes.length <= maxSkillBytes)
              return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          },
        });
        if ('error' in result) return text(result.error, true);
        return instructions(result.body, result.revision);
      } catch {
        signal?.throwIfAborted();
        return text('Unable to read the skill instructions.', true);
      }
    },
  };
}
