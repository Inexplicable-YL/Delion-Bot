import { runWithDeadline } from '../timeout';
import { execFile } from 'node:child_process';
import { basename, dirname, isAbsolute, join, parse, posix, relative, sep } from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import { isIP } from 'node:net';
import type { ReadToolInput, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { hostPorts } from '../../ports';
import { imageMimeOf } from '../../protocol/files';
import {
  helperSession,
  type ScopedFileOperation,
  type ScopedFileResponse,
} from '../../remote/helper';
import { targetKey } from '../../remote/transport';
import { notifyRemoteChange } from '../../remote/events';
import {
  executionMode,
  ownerRow,
  scopedDirectories,
  type ExecutionMode,
  type ScopedDirectory,
} from './mode';
import type { SessionRow } from '../session/store';
import { approveNonPublicRead, deniedMessage } from './approve-tool';
import { fetchPublicWebPage } from '../../capabilities/public-web-fetch';
import { CONTEXT_FILE_NAMES } from '../../capabilities/context-files';
import { commandOutputDirectory } from './command-output';
import { loadPi } from '../pi';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_CONTEXT_BYTES = 200_000;
const MAX_READ_BYTES = 200_000;

type FileRequest = {
  path?: string;
  content?: string;
  oldText?: string;
  newText?: string;
  pattern?: string;
};
type Action = Exclude<ScopedFileOperation['action'], 'stat' | 'create' | 'read' | 'instructions'>;

const virtualRoot = /^\/(privacy|share|project|command-output)(?:\/|$)/;
const commandOutputPath = /^\/command-output\/([a-f0-9-]{36}\.log)$/;
export const windowsDevice = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
export const sensitiveName =
  /^(?:\.git|git~\d+|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.config|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.password-store|\.vault-token|\.env(?:\..*)?|\.delion-bot|appdata|\$recycle\.bin|system volume information|ntuser\.dat(?:[.{].*)?|delion-command[-.].*|.*\.(?:key|pem|pfx|p12|kdbx))$/i;

function absoluteLocalPath(input: string) {
  return process.platform === 'win32'
    ? /^[a-z]:[\\/]/i.test(input)
    : /^\/(?!\/)/.test(input) && !virtualRoot.test(input);
}

export function isVirtualFilePath(path: string) {
  const root = virtualRoot.exec(path.replaceAll('\\', '/'));
  return root !== null && root[1] !== 'command-output';
}

function externalPathPolicy(writable = false) {
  const windows = process.platform === 'win32';
  const { paths } = hostPorts();
  const system = windows ? parse(process.env.SystemRoot ?? 'C:\\Windows').root : '/';
  const application = writable ? paths.applicationCode?.() : undefined;
  const protectedPaths = [
    paths.userData(),
    paths.storage(),
    paths.bundled('scopedfs'),
    ...(application ? [application] : []),
    join(paths.temp(), 'delion-document-reading'),
    join(paths.home(), 'Library'),
    ...(windows
      ? ['Windows', 'ProgramData'].map((name) => join(system, name))
      : [
          '/dev',
          '/proc',
          '/sys',
          '/run',
          '/etc',
          '/private/etc',
          '/root',
          '/System',
          '/Library',
          '/private/var/db',
          '/var/db',
        ]),
  ].flatMap((path) => {
    try {
      return [path, realpathSync.native(path)];
    } catch {
      return [path];
    }
  });
  return (path: string) =>
    path
      .slice(parse(path).root.length)
      .split(windows ? /[\\/]/ : '/')
      .some(
        (name) =>
          sensitiveName.test(name) ||
          (windows && windowsDevice.test(name)) ||
          name === '..' ||
          /[\\:<>|?*"\p{Cc}\p{Cf}]/u.test(name) ||
          (name !== '.' && /[. ]$/.test(name)),
      ) ||
    protectedPaths.some((root) => {
      const key =
        process.platform === 'darwin'
          ? relative(root.toLowerCase(), path.toLowerCase())
          : relative(root, path);
      return key === '' || (!isAbsolute(key) && key !== '..' && !key.startsWith(`..${sep}`));
    });
}

async function externalRead(
  input: string,
  action: 'read' | 'ls',
  limit: number,
  signal: AbortSignal,
  range?: Pick<ScopedFileOperation, 'lineOffset' | 'lineLimit' | 'byteOffset'>,
): Promise<ScopedFileResponse> {
  const protectedPath = externalPathPolicy();
  try {
    signal.throwIfAborted();
    if (protectedPath(input)) throw new Error();
    const path = realpathSync.native(input);
    if (!absoluteLocalPath(path) || protectedPath(path)) throw new Error();
    const result = await runLocalFileAction(
      action === 'ls' ? path : dirname(path),
      { action, path: action === 'ls' ? '.' : basename(path), limit, ...range },
      signal,
    );
    if (action === 'ls' && result.entries)
      result.entries = result.entries.filter((name) => !protectedPath(join(path, name)));
    return result;
  } catch {
    return { error: 'The external path is unavailable or not readable.' };
  }
}

export async function scopedProjectInstructions(project: ScopedDirectory) {
  for (const name of CONTEXT_FILE_NAMES) {
    const result = await runFileAction(
      project,
      { action: 'read', path: name, limit: MAX_CONTEXT_BYTES },
      AbortSignal.timeout(10_000),
    );
    if (result.error) continue;
    const content = Buffer.from(result.data ?? '', 'base64')
      .toString('utf8')
      .replace(/^\uFEFF/, '');
    return content.trim() ? [{ path: `/project/${name}`, content }] : [];
  }
  return [];
}

export type CheckProjectInstructions = (paths: string[], signal: AbortSignal) => Promise<void>;

export function projectInstructionGate(project: ScopedDirectory) {
  const ready = new Map<string, string>();
  const pending = new Map<string, string>();
  return {
    async check(paths: string[], signal: AbortSignal) {
      const keys = new Set<string>();
      for (let input of paths) {
        if (!project.remote && absoluteLocalPath(input)) {
          try {
            input = realpathSync(input);
          } catch {}
          const key = relative(project.host, input);
          if (isAbsolute(key) || key === '..' || key.startsWith(`..${sep}`)) continue;
          input = `/project/${key}`;
        }
        let target: ReturnType<typeof targetPath>;
        try {
          target = targetPath(input, [project]);
        } catch {
          continue;
        }
        if (target.key !== '.') keys.add(target.key);
      }
      let changed = false;
      for (const key of keys) {
        const { instructions = [], error } = await runFileAction(
          project,
          { action: 'instructions', path: key },
          signal,
        );
        if (error) throw new Error(error);
        for (const { path, content } of instructions) {
          const visible = `/project/${path}`;
          if (ready.get(visible) === content) continue;
          pending.set(visible, content);
          changed = true;
        }
      }
      if (changed)
        throw new Error(
          'Project instructions for this path have been loaded. Apply them and retry the operation.',
        );
    },
    context() {
      for (const [path, content] of pending) ready.set(path, content);
      pending.clear();
      return [...ready].map(([path, content]) => ({ path, content }));
    },
  };
}

function targetPath(input: string, directories: ScopedDirectory[], full = false) {
  const path = input.replaceAll('\\', '/');
  const match = virtualRoot.exec(path);
  let root = match ? directories.find(({ name }) => name === `/${match[1]}`) : directories[0];
  let suffix = match ? path.slice(match[0].length) : path;
  if (full && root && !match && (root.remote ? posix.isAbsolute(path) : absoluteLocalPath(path))) {
    if (path.split('/').includes('..')) throw new Error('This path is protected.');
    const relativePath = root.remote ? posix.relative : relative;
    const scoped = directories
      .flatMap((directory) =>
        [directory.host, ...(directory.alias ? [directory.alias] : [])].map((host) => ({
          directory,
          key: relativePath(host, path).replaceAll('\\', '/'),
        })),
      )
      .find(({ key }) => !isAbsolute(key) && key !== '..' && !key.startsWith('../'));
    if (scoped) {
      suffix = scoped.key;
      root = scoped.directory;
    } else {
      const host = root.remote ? '/' : parse(path).root.replaceAll('\\', '/');
      suffix = path.slice(host.length);
      root = { ...root, host, external: true };
    }
  }
  const segments = suffix.split('/').filter((part) => part !== '.');
  if (
    !root ||
    suffix.startsWith('/') ||
    segments.some(
      (segment) =>
        segment === '..' ||
        /[:<>|?*"\p{Cc}\p{Cf}]/u.test(segment) ||
        /[. ]$/.test(segment) ||
        sensitiveName.test(segment) ||
        windowsDevice.test(segment),
    )
  )
    throw new Error('The path is outside the current workspace.');
  return { root, key: segments.filter(Boolean).join('/') || '.' };
}

export function scopedReferencePath(meta: SessionRow, input: string): string {
  const { root, key } = targetPath(input, scopedDirectories(meta));
  if (root.remote) return posix.join(root.host, key);
  const path = join(root.host, key);
  const actual = realpathSync(path);
  if (relative(path, actual) !== '' || !isAbsolute(actual))
    throw new Error('The link is outside the current workspace.');
  return actual;
}

export function scopedPromptPath(meta: SessionRow, input: string): string | null {
  try {
    const directories = scopedDirectories(meta);
    const source =
      directories[0]?.remote && meta.project_id && input.startsWith(`${meta.project_id}:`)
        ? input.slice(meta.project_id.length + 1)
        : input;
    let virtual = source;
    for (const { host, name, remote } of directories) {
      const path = remote ? posix : { isAbsolute, relative };
      if (!path.isAbsolute(source)) continue;
      let canonical = source;
      if (!remote) {
        try {
          canonical = realpathSync(source);
        } catch {}
      }
      const key = path.relative(host, canonical).replaceAll('\\', '/');
      if (path.isAbsolute(key) || key === '..' || key.startsWith('../')) continue;
      virtual = key ? `${name}/${key}` : name;
      break;
    }
    const { root, key } = targetPath(virtual, directories, executionMode(meta) === 'full');
    if (root.external) return virtual;
    return key === '.' ? root.name : `${root.name}/${key}`;
  } catch {
    return null;
  }
}

async function runFileAction(
  root: ScopedDirectory,
  request: ScopedFileOperation,
  signal: AbortSignal,
  full = false,
): Promise<ScopedFileResponse> {
  const run = async () => {
    if (root.remote) {
      try {
        const result = await helperSession(root.remote).scopedFile(
          root.host,
          { ...request, ...(full && { full: true }) },
          signal,
        );
        if (request.writable && !result.error)
          notifyRemoteChange(posix.dirname(posix.join(root.host, request.path)));
        return result;
      } catch {
        return { error: 'The remote file sandbox could not complete the operation.' };
      }
    }
    return runLocalFileAction(root.host, request, signal);
  };
  if (!request.writable) return run();
  const { withFileMutationQueue } = await loadPi();
  return withFileMutationQueue(
    root.remote ? posix.join(root.host, request.path) : join(root.host, request.path),
    run,
  );
}

export function scopedFileBroker() {
  return join(
    hostPorts().paths.bundled('scopedfs'),
    process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs',
  );
}

export function runLocalFileAction(
  directory: string,
  request: ScopedFileOperation,
  signal: AbortSignal,
): Promise<ScopedFileResponse> {
  return new Promise((resolve) => {
    const child = execFile(
      scopedFileBroker(),
      [directory],
      { env: {}, windowsHide: true, signal, timeout: 10_000, maxBuffer: 8 * 1024 * 1024 },
      (error, output) => {
        if (error || signal.aborted) {
          resolve({ error: 'The file sandbox could not complete the operation.' });
          return;
        }
        try {
          resolve(JSON.parse(output) as ScopedFileResponse);
        } catch {
          resolve({ error: 'The file sandbox returned an invalid response.' });
        }
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify(request));
  });
}

export async function readScopedReference(
  meta: SessionRow,
  input: string,
  action: 'read' | 'stat',
  signal?: AbortSignal,
  directories = scopedDirectories(meta),
) {
  const full = executionMode(meta) === 'full';
  const { root, key } = targetPath(input, directories, full);
  const result = await runFileAction(
    root,
    { action, path: key, limit: MAX_IMAGE_BYTES },
    signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
    full,
  );
  if (result.error) throw new Error(result.error);
  return result;
}

export type CommandInspection = Pick<
  ScopedFileOperation,
  'pattern' | 'glob' | 'maxDepth' | 'filesOnly' | 'skipHidden' | 'limit' | 'byteOffset'
> & { action: 'read' | 'ls' | 'find' | 'grep' };

export function inspectCommandPath(
  directories: ScopedDirectory[],
  input: string,
  request: CommandInspection,
  signal: AbortSignal,
  full = false,
): Promise<ScopedFileResponse> {
  if (
    !full &&
    !directories[0]?.remote &&
    absoluteLocalPath(input) &&
    (request.action === 'read' || request.action === 'ls')
  )
    return externalRead(input, request.action, request.limit ?? MAX_IMAGE_BYTES, signal);
  const { root, key } = targetPath(input, directories, full);
  return runFileAction(root, { limit: MAX_IMAGE_BYTES, ...request, path: key }, signal, full);
}

export function commandCopyTarget(directories: ScopedDirectory[], destination: string) {
  try {
    const { root, key } = targetPath(destination, directories);
    return root.remote ? null : { root, key };
  } catch {
    return null;
  }
}

export async function copyCommandFile(
  directories: ScopedDirectory[],
  source: string,
  { root, key }: NonNullable<ReturnType<typeof commandCopyTarget>>,
  signal: AbortSignal,
  full = false,
) {
  const read = await inspectCommandPath(directories, source, { action: 'read' }, signal, full);
  if (read.error) return read;
  const stat = await runFileAction(root, { action: 'stat', path: key }, signal);
  if (stat.kind === 'directory')
    key = posix.join(key, posix.basename(source.replaceAll('\\', '/')));
  const original = commandCopyTarget(directories, source);
  if (original?.root === root && original.key === key)
    return { error: 'The source and destination are the same file.' };
  const checked = targetPath(`${root.name}/${key}`, directories);
  return writeCommandFile(
    { root, key: checked.key },
    Buffer.from(read.data ?? '', 'base64'),
    signal,
  );
}

export function writeCommandFile(
  { root, key }: NonNullable<ReturnType<typeof commandCopyTarget>>,
  bytes: Buffer,
  signal: AbortSignal,
  full = false,
) {
  signal.throwIfAborted();
  return runFileAction(
    root,
    {
      action: 'write',
      path: key,
      data: bytes.toString('base64'),
      writable: true,
    },
    signal,
    full,
  );
}

const textResult = (text: string, isError = false) => ({
  content: [{ type: 'text' as const, text }],
  details: undefined,
  ...(isError ? { isError: true } : {}),
});

function listResult({ entries = [], limited = false }: ScopedFileResponse) {
  return textResult(JSON.stringify({ entries, limited }));
}

function readPageResult(result: ScopedFileResponse) {
  const text = Buffer.from(result.data ?? '', 'base64').toString('utf8');
  const next = result.nextOffset
    ? { offset: result.nextOffset }
    : result.nextByteOffset
      ? { byteOffset: result.nextByteOffset }
      : null;
  return {
    ...textResult(
      next
        ? `${text}\n\n[Pass ${JSON.stringify(next)} with the same path to continue reading.]`
        : text,
    ),
    details: next ? { next } : undefined,
    structuredContent: { output: text, truncated: next !== null, next },
  };
}

async function externalChange(
  session: string,
  action: 'write' | 'edit' | 'mkdir' | 'delete',
  params: FileRequest & { path: string },
  signal: AbortSignal,
) {
  const { path, content, oldText, newText } = params;
  const protectedPath = externalPathPolicy(true);
  let directory: string;
  let key: string;
  let operation: typeof action | 'create' = action;
  try {
    if (protectedPath(path) || /[\\/]$/.test(path)) throw new Error();
    directory = realpathSync.native(dirname(path));
    key = basename(path);
    const target = join(directory, key);
    if (!absoluteLocalPath(directory) || protectedPath(target)) throw new Error();
    const current = lstatSync(target, { throwIfNoEntry: false });
    if (action === 'mkdir') {
      if (current?.isDirectory()) return textResult(path);
      if (current) throw new Error();
    } else if (!current && action === 'write') operation = 'create';
    else if (!current?.isFile() || protectedPath(realpathSync.native(target))) throw new Error();
  } catch {
    return textResult('The external path is unavailable or not writable.', true);
  }
  const create = operation === 'create' || operation === 'mkdir';
  const data = operation === 'edit' ? newText : content;
  if (
    Buffer.byteLength(data ?? '') > MAX_IMAGE_BYTES ||
    Buffer.byteLength(oldText ?? '') > MAX_IMAGE_BYTES
  )
    return textResult('Content is limited to 5 MB.', true);
  const approval = await hostPorts().desktop.approve?.({
    kind: 'tool',
    session,
    title: create ? '在外部目录新建' : action === 'delete' ? '删除外部文件' : '修改外部文件',
    fields: [
      { label: '路径', value: join(directory, key) },
      ...(oldText === undefined ? [] : [{ label: '替换前', value: oldText }]),
      ...(data === undefined ? [] : [{ label: '内容', value: data }]),
    ],
    ...(create && {
      grant: {
        keys: [
          `auto-create-entry:${process.platform === 'win32' ? directory.toLowerCase() : directory}`,
        ],
        label: `在 ${directory} 新建文件或文件夹`,
      },
    }),
    signal,
  });
  if (!approval?.approved || signal.aborted)
    return textResult(deniedMessage('File operation not approved', approval), true);
  const { withFileMutationQueue } = await loadPi();
  const result = await withFileMutationQueue(join(directory, key), () =>
    runLocalFileAction(
      directory,
      {
        action: operation,
        path: key,
        content: data,
        oldText,
        writable: true,
      },
      signal,
    ),
  );
  return result.error ? textResult(result.error, true) : textResult(path);
}

export function downloadTool(
  meta: SessionRow,
  mode: ExecutionMode,
  checkInstructions?: CheckProjectInstructions,
): ToolDefinition | null {
  const automatic = mode === 'auto-approval';
  const directories = scopedDirectories(meta);
  if (!directories.length) return null;
  return {
    name: 'download_file',
    label: 'Download file',
    description:
      'Download the original binary from an HTTPS URL to a file in the current workspace. Maximum size is 5 MiB. If the server redirects, call this tool again with the returned URL.',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', maxLength: 8192 }, path: { type: 'string' } },
      required: ['url', 'path'],
    } as unknown as ToolDefinition['parameters'],
    async execute(_id, input: { url: string; path: string }, signal) {
      let target: ReturnType<typeof targetPath>;
      let url: URL;
      try {
        target = targetPath(input.path, directories);
        url = new URL(input.url);
        if (
          target.key === '.' ||
          url.protocol !== 'https:' ||
          url.username ||
          url.password ||
          isIP(url.hostname.replace(/^\[|\]$/g, '')) ||
          !url.hostname.includes('.') ||
          /\.(?:local|localhost|internal)\.?$/i.test(url.hostname)
        )
          throw new Error();
      } catch {
        return textResult(
          'Provide a public HTTPS address and a destination inside the current workspace.',
          true,
        );
      }
      return runWithDeadline(signal, 15_000, 'DOWNLOAD_TIMEOUT', async (cancellation) => {
        await checkInstructions?.([input.path], cancellation);
        try {
          const options: RequestInit = {
            credentials: 'omit',
            redirect: 'manual',
            signal: cancellation,
          };
          const response = automatic
            ? await fetchPublicWebPage(url, options, (target) =>
                approveNonPublicRead(ownerRow(meta).id, target, cancellation),
              )
            : await fetch(url, options);
          const location =
            response.status >= 300 && response.status < 400 && response.headers.get('location');
          if (location) {
            await response.body?.cancel();
            return textResult(JSON.stringify({ redirect: new URL(location, url).toString() }));
          }
          if (
            !response.ok ||
            !response.body ||
            Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES
          ) {
            await response.body?.cancel();
            return textResult('The file cannot be downloaded or exceeds 5 MiB.', true);
          }
          const reader = response.body.getReader();
          const chunks = [];
          let size = 0;
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              size += value.length;
              if (size > MAX_IMAGE_BYTES) return textResult('The file exceeds 5 MiB.', true);
              chunks.push(value);
            }
          } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
          }
          cancellation.throwIfAborted();
          const { root, key } = target;
          const result = await runFileAction(
            root,
            {
              action: 'write',
              path: key,
              data: Buffer.concat(chunks).toString('base64'),
              writable: true,
            },
            cancellation,
            mode === 'full',
          );
          return result.error ? textResult(result.error, true) : textResult(`${root.name}/${key}`);
        } catch {
          return textResult('Unable to download or save the file.', true);
        }
      });
    },
  };
}

export function pagedReadTool(
  pi: Awaited<ReturnType<typeof loadPi>>,
  cwd: string,
  description: string,
  readFile: (
    path: string,
    request: Omit<ScopedFileOperation, 'path'> & { action: 'read'; limit: number },
    signal: AbortSignal,
    cwd: string,
  ) => Promise<ScopedFileResponse>,
): ToolDefinition {
  const nativeRead = pi.createReadToolDefinition(cwd);
  return {
    ...nativeRead,
    description,
    outputSchema: {
      anyOf: [
        {
          type: 'object',
          properties: {
            output: { type: 'string' },
            truncated: { type: 'boolean' },
            next: {
              anyOf: [
                {
                  type: 'object',
                  properties: { offset: { type: 'integer', minimum: 1 } },
                  required: ['offset'],
                },
                {
                  type: 'object',
                  properties: { byteOffset: { type: 'integer', minimum: 0 } },
                  required: ['byteOffset'],
                },
                { type: 'null' },
              ],
            },
          },
          required: ['output', 'truncated', 'next'],
        },
        nativeRead.outputSchema!,
      ],
    } as ToolDefinition['outputSchema'],
    parameters: {
      ...nativeRead.parameters,
      properties: {
        ...nativeRead.parameters.properties,
        offset: { ...nativeRead.parameters.properties.offset, type: 'integer', minimum: 1 },
        limit: { ...nativeRead.parameters.properties.limit, type: 'integer', minimum: 1 },
        byteOffset: {
          type: 'integer',
          minimum: 0,
          description:
            'Read a page starting at this zero-based byte offset in place of offset and limit.',
        },
      },
    },
    async execute(id, params: ReadToolInput & { byteOffset?: number }, signal, onUpdate, context) {
      const cancellation = signal ?? new AbortController().signal;
      if (cancellation.aborted) return textResult('The operation was cancelled.', true);
      const mime = imageMimeOf(params.path);
      const image = mime && mime !== 'image/svg+xml';
      const range = !image
        ? params.byteOffset == null
          ? { lineOffset: params.offset ?? 1, lineLimit: params.limit ?? pi.DEFAULT_MAX_LINES }
          : { byteOffset: params.byteOffset }
        : undefined;
      const limit = image ? MAX_IMAGE_BYTES : MAX_READ_BYTES;
      const result = await readFile(
        params.path,
        { action: 'read', limit, ...range },
        cancellation,
        context?.cwd || cwd,
      );
      if (result.error) return textResult(result.error, true);
      if (image) {
        const imageReader = pi.createReadToolDefinition(cwd, {
          operations: {
            access: async () => cancellation.throwIfAborted(),
            readFile: async () => Buffer.from(result.data ?? '', 'base64'),
            detectImageMimeType: async () => mime,
          },
        });
        return imageReader.execute(id, { path: 'image' }, cancellation, onUpdate, context);
      }
      return readPageResult(result);
    },
  } as ToolDefinition;
}

export function scopedFileTools(
  meta: SessionRow,
  pi: Awaited<ReturnType<typeof loadPi>>,
  mode: ExecutionMode,
  checkInstructions?: CheckProjectInstructions,
) {
  const owner = ownerRow(meta);
  const directories = scopedDirectories(owner);
  const full = mode === 'full';
  const cwd = directories[0]?.name ?? '/command-output';
  const fileKey = (path: string) => {
    const full = executionMode(meta) === 'full';
    try {
      if (!full && directories.length && !directories[0]?.remote && absoluteLocalPath(path))
        return realpathSync.native(path);
      const { root, key } = targetPath(path, directories, full);
      return root.remote ? posix.join(root.host, key) : realpathSync.native(join(root.host, key));
    } catch {
      return null;
    }
  };
  const read = pagedReadTool(
    pi,
    cwd,
    directories.length
      ? 'Read text, an image, or a command output file. Each text page contains up to 200 KB. Use offset and limit to read text by line. Local sessions also accept absolute paths for ordinary external files.'
      : 'Read a command output file from this session using its full_output_path. Each text page contains up to 200 KB.',
    async (path, request, signal) => {
      const commandOutput = commandOutputPath.exec(path);
      if (commandOutput) {
        try {
          return await runLocalFileAction(
            realpathSync(commandOutputDirectory(owner.id)),
            { ...request, path: commandOutput[1]! },
            signal,
          );
        } catch {
          return { error: 'This session has no such command output file.' };
        }
      }
      await checkInstructions?.([path], signal);
      if (!full && directories.length && !directories[0]?.remote && absoluteLocalPath(path))
        return externalRead(path, 'read', request.limit, signal, request);
      let target: ReturnType<typeof targetPath>;
      try {
        target = targetPath(path, directories, full);
      } catch {
        return { error: 'The path is outside the current workspace.' };
      }
      return runFileAction(target.root, { ...request, path: target.key }, signal, full);
    },
  );
  if (!directories.length) return { tools: [read], fileKey };
  const createTool = (
    action: Action,
    description: string,
    parameters: ToolDefinition['parameters'],
  ): ToolDefinition => ({
    name: action,
    label: action,
    description,
    parameters,
    async execute(_id, params: FileRequest, signal) {
      const cancellation = signal ?? new AbortController().signal;
      if (cancellation.aborted) return textResult('The operation was cancelled.', true);
      await checkInstructions?.([params.path ?? '.'], cancellation);
      if (
        !full &&
        params.path &&
        !directories[0]?.remote &&
        absoluteLocalPath(params.path) &&
        action === 'ls'
      ) {
        const result = await externalRead(params.path, action, pi.DEFAULT_MAX_BYTES, cancellation);
        if (result.error) return textResult(result.error, true);
        return listResult(result);
      }
      if (
        (mode === 'approval' || mode === 'auto-approval') &&
        params.path &&
        !directories[0]?.remote &&
        absoluteLocalPath(params.path) &&
        (action === 'write' || action === 'edit' || action === 'mkdir' || action === 'delete')
      ) {
        const project = directories.find(({ name }) => name === '/project');
        const key = project && relative(project.host, params.path);
        if (project && key && !isAbsolute(key) && key !== '..' && !key.startsWith(`..${sep}`)) {
          params = { ...params, path: `/project/${key.replaceAll('\\', '/')}` };
        } else {
          return externalChange(owner.id, action, { ...params, path: params.path }, cancellation);
        }
      }
      let target: ReturnType<typeof targetPath>;
      try {
        target = targetPath(params.path ?? '.', directories, full);
      } catch {
        return textResult('The path is outside the current workspace.', true);
      }
      const { root, key } = target;
      const visible = root.external
        ? params.path!
        : key === '.'
          ? root.name
          : `${root.name}/${key}`;
      const writable =
        action === 'write' || action === 'edit' || action === 'mkdir' || action === 'delete';
      const content = action === 'edit' ? params.newText : params.content;
      if (
        writable &&
        (Buffer.byteLength(content ?? '') > MAX_IMAGE_BYTES ||
          Buffer.byteLength(params.oldText ?? '') > MAX_IMAGE_BYTES ||
          key === '.')
      )
        return textResult('Choose a named file. Content is limited to 5 MB.', true);
      if (!full && writable && (mode === 'approval' || root.remote || action === 'delete')) {
        const executor = root.remote ? targetKey(root.remote) : 'local';
        const parent = posix.dirname(key);
        const directory = parent === '.' ? root.name : `${root.name}/${parent}`;
        const verb = { write: '写入文件', edit: '编辑文件', mkdir: '创建目录', delete: '删除文件' }[
          action
        ];
        const approval = await hostPorts().desktop.approve?.({
          kind: 'file',
          session: owner.id,
          action,
          path: root.remote
            ? `${root.remote.host}: ${posix.join(root.host, key)}`
            : join(root.host, key),
          oldText: params.oldText,
          content,
          ...(action !== 'delete' && {
            grant: {
              keys: ['file-operation:' + JSON.stringify([executor, root.host, key, action])],
              label: `${verb} ${visible}`,
              directory: {
                key: 'directory-operation:' + JSON.stringify([executor, root.host, parent, action]),
                label: `在 ${directory} 中${verb}（仅直属条目）`,
              },
            },
          }),
          signal: cancellation,
        });
        if (!approval?.approved || cancellation.aborted)
          return textResult(deniedMessage('File operation not approved', approval), true);
      }
      const result = await runFileAction(
        root,
        {
          action,
          path: key,
          content,
          oldText: params.oldText,
          pattern: params.pattern,
          writable,
        },
        cancellation,
        full,
      );
      if (result.error) return textResult(result.error, true);
      if (writable) return textResult(visible);
      if (action === 'ls') return listResult(result);
      const prefix = root.external ? root.host.replaceAll('\\', '/').replace(/\/$/, '') : root.name;
      const matches =
        action === 'find'
          ? (result.entries ?? []).map((path) => `${prefix}/${path}`)
          : (result.matches ?? []).map((match) => ({
              ...match,
              path: `${prefix}/${match.path}`,
            }));
      return textResult(
        JSON.stringify({
          matches,
          limited: Boolean(result.limited),
          ...(result.skippedFiles && { skippedFiles: result.skippedFiles }),
        }),
      );
    },
  });
  const path = { type: 'string' };
  const string = { type: 'string' };
  const parameters = (properties: Record<string, object>, required: string[]) =>
    ({ type: 'object', properties, required }) as unknown as ToolDefinition['parameters'];
  const tools = [
    read,
    createTool(
      'ls',
      'List up to 1,000 directory entries. If limited is true, the listing is incomplete. Local sessions also accept absolute local paths.',
      parameters({ path }, []),
    ),
    createTool(
      'find',
      'Find names by glob pattern inside a current chat directory.',
      parameters({ path, pattern: string }, ['pattern']),
    ),
    createTool(
      'grep',
      'Find text matching a regular expression. If limited is true, some content was not searched or returned.',
      parameters({ path, pattern: string }, ['pattern']),
    ),
  ];
  if (mode !== 'plan') {
    const nativeWrite = pi.createWriteToolDefinition(cwd);
    tools.push(
      {
        ...nativeWrite,
        ...createTool('write', 'Write a file in a current chat directory.', nativeWrite.parameters),
      } as ToolDefinition,
      createTool(
        'edit',
        'Replace one exact occurrence of text in a current chat file.',
        parameters({ path, oldText: string, newText: string }, ['path', 'oldText', 'newText']),
      ),
      createTool(
        'mkdir',
        'Create a directory. Outside the working directories, creation requires permission for the parent directory.',
        parameters({ path }, ['path']),
      ),
      createTool('delete', 'Delete one file after approval.', parameters({ path }, ['path'])),
    );
  }
  return { tools, fileKey };
}
