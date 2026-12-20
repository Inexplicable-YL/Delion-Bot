import { t as i18nT } from '../../../core/protocol/i18n';
import { open } from 'node:fs/promises';
import { z } from 'zod';
import { resourceRefSchema, type ResourceRef, workspaceEntryIdSchema } from '../contract';
import { resourceResolver } from '../../../core/capabilities/resources';
import { entry, entryLocalPath } from './entry';
import { importWorkspaceFiles } from './entries';
import { workspaceFilePath } from './documents';
import { localFileFormat, textRevision } from './files';
import {
  TEXT_PREVIEW_MAX_BYTES,
  formatByName,
  imageMimeOf,
  isTextContent,
} from '../../../core/protocol/files';
import { hostPorts } from '../../../core/ports';
import { errorMessage } from '../../../core/protocol/contract';
import { LocalizedError } from '../../../core/errors';
import { assertSessionPathAccess } from '../../../core/agent/sandbox/scoped-files';

export interface ResourceContent {
  title: string;
  format: 'file' | 'text' | 'markdown' | 'html' | 'image';
  text?: string;
  bytes?: Uint8Array;
  mime?: string;
  revision?: string;
  url?: string;
}

export async function readWorkspaceResource(id: string): Promise<ResourceContent> {
  const item = entry(id);
  if (item.kind !== 'file')
    throw new LocalizedError('Choose a file to read.', i18nT('workspace.please_select_a_file'));
  const named = formatByName(item.path ?? item.name);
  if (named && named !== 'markdown' && named !== 'image')
    return { title: item.name, format: 'file' };
  const path = await workspaceFilePath(id);
  const format = localFileFormat(path);
  if (format !== 'text' && format !== 'markdown' && format !== 'image')
    return { title: item.name, format: 'file' };
  await using file = await open(path, 'r');
  const stats = await file.stat();
  if (stats.size > TEXT_PREVIEW_MAX_BYTES)
    throw new LocalizedError(
      'The file is large. Open it in an external application.',
      i18nT('workspace.the_file_is_large'),
    );
  const bytes = await file.readFile();
  if (format === 'image')
    return {
      title: item.name,
      format: 'image',
      bytes,
      mime: imageMimeOf(path),
      revision: `${stats.mtimeMs}-${stats.size}`,
    };
  if (!isTextContent(bytes)) return { title: item.name, format: 'file' };
  const content = bytes.toString('utf8');
  return { title: item.name, format, text: content, revision: textRevision(content) };
}

export async function withResourceFile<T>(
  source: ResourceRef,
  consume: (path: string) => Promise<T> | T,
  sessionId?: string,
): Promise<T> {
  source = resourceRefSchema.parse(source);
  const resolver = resourceResolver(source.type);
  const read = async (path: string) => {
    if (sessionId) await assertSessionPathAccess(sessionId, path);
    return consume(path);
  };
  if (resolver.path) return read(await resolver.path(source));
  if (!resolver.withFile)
    throw new LocalizedError('Choose a project file.', i18nT('workspace.please_select_a_project'));
  return resolver.withFile(source, read);
}

export async function copyResourceToProject(input: unknown, sessionId?: string) {
  const { source, parentId } = z
    .object({ source: resourceRefSchema, parentId: workspaceEntryIdSchema })
    .strict()
    .parse(input);
  if (sessionId) await assertSessionPathAccess(sessionId, entryLocalPath(entry(parentId)), 'write');
  return withResourceFile(
    source,
    (path) => {
      const [entry] = importWorkspaceFiles(parentId, [path]);
      return { ref: { type: 'workspace' as const, id: entry!.id }, entry: entry! };
    },
    sessionId,
  );
}

export async function openResourceFile(ref: ResourceRef): Promise<void> {
  const parsed = resourceRefSchema.parse(ref);
  const { path } = resourceResolver(parsed.type);
  if (!path) throw new Error(i18nT('workspace.only_supports_profile_files'));
  await hostPorts()
    .desktop.open(await path(parsed))
    .catch((error: unknown) => {
      throw new Error(
        i18nT('workspace.unable_to_open_with', {
          value0: errorMessage(error),
        }),
      );
    });
}
