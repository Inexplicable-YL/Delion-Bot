import { homedir } from 'node:os';
import { isAbsolute, parse, posix, relative, resolve } from 'node:path';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { helperSession, type ScopedFileOperation } from '../../remote/helper';
import { notifyRemoteChange } from '../../remote/events';
import { remotePath } from '../../remote/operations';
import type { RemoteTarget } from '../../remote/transport';
import { loadPi, toolFilePath } from '../pi';
import { pagedReadTool, runLocalFileAction, sensitiveName, windowsDevice } from './scoped-files';

export async function fullFileTools(
  cwd: string,
  remote?: RemoteTarget,
  localDirectories: readonly string[] = [],
): Promise<ToolDefinition[]> {
  const pi = await loadPi();
  const run = async (
    path: string,
    request: Omit<ScopedFileOperation, 'path'>,
    signal?: AbortSignal,
  ) => {
    const absolute = remote ? remotePath(path) : path;
    const directory = localDirectories.find((parent) => {
      const key = relative(parent, absolute).replaceAll('\\', '/');
      return !isAbsolute(key) && key !== '..' && !key.startsWith('../');
    });
    const root = remote ? '/' : (directory ?? parse(absolute).root);
    const key = remote ? absolute.slice(1) : relative(root, absolute).replaceAll('\\', '/');
    if (
      !root ||
      (!remote && !isAbsolute(path)) ||
      (!remote && process.platform === 'win32' && !/^[a-z]:[\\/]$/i.test(parse(root).root)) ||
      key
        .split('/')
        .some(
          (part) =>
            part === '..' ||
            sensitiveName.test(part) ||
            windowsDevice.test(part) ||
            /[:<>|?*"\p{Cc}\p{Cf}]/u.test(part) ||
            (part !== '.' && /[. ]$/.test(part)),
        )
    )
      throw new Error('This path is protected. Choose an ordinary file or directory.');
    const cancellation = signal ?? AbortSignal.timeout(10_000);
    const operation = { ...request, path: key || '.' };
    const result = remote
      ? await helperSession(remote).scopedFile(root, { ...operation, full: true }, cancellation)
      : await runLocalFileAction(root, operation, cancellation);
    if (result.error) throw new Error(result.error);
    if (key && key !== '.') {
      if (request.action === 'find')
        result.entries = result.entries?.map((entry) => entry.slice(key.length + 1));
      if (result.matches)
        result.matches = result.matches.map((entry) => ({
          ...entry,
          path: entry.path === key ? posix.basename(key) : entry.path.slice(key.length + 1),
        }));
    }
    return result;
  };
  const readFile = async (path: string) =>
    Buffer.from((await run(path, { action: 'read', limit: 5 * 1024 * 1024 })).data ?? '', 'base64');
  const access = async (path: string) => {
    await run(path, { action: 'stat' });
  };
  const writeFile = async (path: string, content: string) => {
    await run(path, { action: 'write', content, writable: true });
    if (remote) notifyRemoteChange(posix.dirname(remotePath(path)));
  };
  const searchPath = (path: string, base: string) => {
    if (remote)
      return /^[a-z]:[\\/]/i.test(path)
        ? remotePath(path)
        : posix.resolve(base, path.replaceAll('\\', '/'));
    return path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(base, path);
  };
  const find = pi.createFindToolDefinition(cwd);
  const grep = pi.createGrepToolDefinition(cwd);
  return [
    pagedReadTool(
      pi,
      cwd,
      'Read permitted text files or images. Use offset and limit for line pages or byteOffset for byte pages.',
      (path, request, signal, base) => run(toolFilePath(path, base), request, signal),
    ),
    pi.createEditToolDefinition(cwd, { operations: { access, readFile, writeFile } }),
    pi.createWriteToolDefinition(cwd, { operations: { mkdir: async () => {}, writeFile } }),
    pi.createLsToolDefinition(cwd, {
      operations: {
        exists: async (path) => {
          await access(path);
          return true;
        },
        stat: async (path) => {
          const { kind } = await run(path, { action: 'stat' });
          return { isDirectory: () => kind === 'directory' };
        },
        readdir: async (path) => (await run(path, { action: 'ls' })).entries ?? [],
      },
    }),
    {
      ...find,
      description:
        'Find permitted paths by glob pattern. If the search is incomplete, narrow the directory or glob.',
      async execute(_id, { path = '.', pattern, limit = 200 }, signal, _onUpdate, context) {
        const result = await run(
          searchPath(path, context?.cwd ?? cwd),
          {
            action: 'find',
            pattern: pattern.replace(/^\*\*\//, ''),
            limit: Math.max(1, Math.floor(limit)),
          },
          signal,
        );
        const truncated = pi.truncateHead(result.entries?.join('\n') ?? 'No files found');
        return {
          content: [
            {
              type: 'text',
              text:
                truncated.content +
                (result.limited || truncated.truncated ? '\n[Search incomplete]' : ''),
            },
          ],
          details: undefined,
        };
      },
    } satisfies typeof find,
    {
      ...grep,
      description:
        'Search permitted files for a regular expression. If the search is incomplete, narrow the directory or pattern.',
      async execute(
        _id,
        { path = '.', pattern, glob, literal, ignoreCase, limit, context },
        signal,
        _onUpdate,
        toolContext,
      ) {
        const root = searchPath(path, toolContext?.cwd ?? cwd);
        const expression = literal ? pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pattern;
        const result = await run(
          root,
          {
            action: 'grep',
            pattern: ignoreCase ? '(?i)' + expression : expression,
            glob: glob?.replace(/^\*\*\//, ''),
            limit: Math.max(1, Math.floor(limit ?? 100)),
            context: context && Math.floor(context),
          },
          signal,
        );
        const output =
          result.matches
            ?.flatMap(({ path, line, text, context = [] }) => [
              ...context
                .filter((item) => item.line < line)
                .map((item) => `${path}-${item.line}- ${item.text}`),
              `${path}:${line}: ${text}`,
              ...context
                .filter((item) => item.line > line)
                .map((item) => `${path}-${item.line}- ${item.text}`),
            ])
            .join('\n') ?? (result.limited ? '' : 'No matches found');
        const truncated = pi.truncateHead(output);
        return {
          content: [
            {
              type: 'text',
              text:
                truncated.content +
                (result.limited || truncated.truncated ? '\n[Search incomplete]' : ''),
            },
          ],
          details: undefined,
        };
      },
    } satisfies typeof grep,
  ] as ToolDefinition[];
}
