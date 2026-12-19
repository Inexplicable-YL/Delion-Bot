import { inspectFile, fileInspectionParameters, type FileInspection } from './file-inspection';
import { hasDeadline, runWithDeadline } from '../tools/timeout';
import { execFile } from 'node:child_process';
import { basename, dirname, isAbsolute, join, parse, posix, relative, sep } from 'node:path';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { isIP } from 'node:net';
import type { ReadToolInput, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { hostPorts, requestApproval, type ApprovalRequest } from '../../ports';
import { imageMimeOf, imageMimeOfBytes, isTextContent } from '../../protocol/files';
import {
  helperSession,
  type ScopedFileOperation,
  type ScopedFileResponse,
} from '../../remote/helper';
import { targetKey } from '../../remote/transport';
import { notifyRemoteChange } from '../../remote/events';
import {
  fullAccess,
  ownerRow,
  resolvePolicy,
  scopedDirectories,
  type ExecutionMode,
  type ScopedDirectory,
} from './mode';
import { row, sessionPreferences, type SessionRow } from '../session/store';
import { documentJobsDirectory } from '../../capabilities/documents';
import { permissionGates, webRouting } from './permission-gates';
import { canRememberFileApproval } from './permission-grants';
import { deniedMessage } from './approve-tool';
import { fetchPublicWebPage } from '../../capabilities/public-web-fetch';
import { CONTEXT_FILE_NAMES } from '../../capabilities/context-files';
import { commandOutputDirectory } from './command-output';
import { taskOutputDirectory } from '../tasks/tasks';
import { loadPi } from '../pi';
import { localSandboxHelper } from './confine';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_CONTEXT_BYTES = 200_000;
const MAX_READ_BYTES = 200_000;
const MAX_PROGRAM_READ_BYTES = 512 * 1024;

type FileRequest = {
  path?: string;
  content?: string;
  oldText?: string;
  newText?: string;
  pattern?: string;
  offset?: number;
  limit?: number;
};
type Action = Exclude<ScopedFileOperation['action'], 'stat' | 'create' | 'read' | 'instructions'>;

export const windowsDevice = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const sensitiveName =
  /^(?:\.git|git~\d+|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.config|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.password-store|\.vault-token|\.env(?:\..*)?|\.delion-bot|appdata|\$recycle\.bin|system volume information|ntuser\.dat(?:[.{].*)?|delion-command[-.].*|.*\.(?:key|pem|pfx|p12|kdbx))$/i;

function absoluteLocalPath(input: string) {
  return process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(input) : /^\/(?!\/)/.test(input);
}

export function insideDirectories(input: string, directories: ScopedDirectory[]) {
  return directories.some(({ host, remote }) => {
    const path = remote ? posix : { relative, isAbsolute };
    const key = path.relative(host, input);
    return (
      !path.isAbsolute(key) && key !== '..' && !key.startsWith('../') && !key.startsWith('..\\')
    );
  });
}

function externalProtectedPaths(writable = false) {
  const windows = process.platform === 'win32';
  const { paths } = hostPorts();
  const system = windows ? parse(process.env.SystemRoot ?? 'C:\\Windows').root : '/';
  const application = writable ? paths.applicationCode?.() : undefined;
  return [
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
}

function externalPathPolicy(writable = false) {
  const windows = process.platform === 'win32';
  const protectedPaths = externalProtectedPaths(writable);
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
  action: CommandInspection['action'],
  limit: number,
  signal: AbortSignal,
  range?: Omit<CommandInspection, 'action' | 'limit'>,
): Promise<ScopedFileResponse> {
  const protectedPath = externalPathPolicy();
  try {
    signal.throwIfAborted();
    if (protectedPath(input)) return { error: 'Access to this protected path is not permitted.' };
    const path = realpathSync.native(input);
    if (!absoluteLocalPath(path) || protectedPath(path))
      return { error: 'Access to this protected path is not permitted.' };
    const directory = parse(path).root;
    const excludedPaths = externalProtectedPaths()
      .map((protectedPath) => relative(directory, protectedPath).replaceAll('\\', '/'))
      .filter((key) => key && !isAbsolute(key) && key !== '..' && !key.startsWith('../'));
    return await runLocalFileAction(
      directory,
      {
        action,
        path: relative(directory, path).replaceAll('\\', '/') || '.',
        limit,
        ...range,
        excludedPaths,
      },
      signal,
    );
  } catch {
    if (signal.aborted) return { error: 'The operation was cancelled.' };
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
    return content.trim() ? [{ path: `${project.host}/${name}`, content }] : [];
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
          input = key;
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
          const visible = `${project.host}/${path}`;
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
  let root = directories[0];
  let suffix = path;
  if (
    root &&
    directories.some((directory) =>
      directory.remote ? posix.isAbsolute(path) : absoluteLocalPath(path),
    )
  ) {
    if (path.split('/').includes('..')) throw new Error('This path is protected.');
    const scoped = directories
      .flatMap((directory) =>
        [directory.host, ...(directory.alias ? [directory.alias] : [])].map((host) => ({
          directory,
          key: (directory.remote ? posix.relative : relative)(host, path).replaceAll('\\', '/'),
        })),
      )
      .find(({ key }) => !isAbsolute(key) && key !== '..' && !key.startsWith('../'));
    if (scoped) {
      suffix = scoped.key;
      root = scoped.directory;
    } else if (full) {
      const host = root.remote ? '/' : parse(path).root.replaceAll('\\', '/');
      suffix = path.slice(host.length);
      root = { ...root, host, external: true };
    } else {
      throw new Error('The path is outside the current workspace.');
    }
  }
  const segments = suffix.split('/').filter((part) => part !== '.');
  if (
    !root ||
    suffix.startsWith('/') ||
    segments.some(
      (segment) =>
        segment === '..' || /[:<>|?*"\p{Cc}\p{Cf}]/u.test(segment) || /[. ]$/.test(segment),
    )
  )
    throw new Error('The path is outside the current workspace.');
  if (segments.some((segment) => sensitiveName.test(segment) || windowsDevice.test(segment)))
    throw new Error('Access to this protected path is not permitted.');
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
    const policy = resolvePolicy(meta);
    const remote = Boolean(policy.directories[0]?.remote);
    const directory = !remote && input.endsWith('/') && absoluteLocalPath(input);
    if (directory && !insideDirectories(input, policy.directories)) {
      const protectedPath = externalPathPolicy();
      if (protectedPath(input)) return null;
      const actual = realpathSync.native(input);
      if (protectedPath(actual) || !statSync(actual).isDirectory()) return null;
      return input;
    }
    const source =
      remote && meta.project_id && input.startsWith(`${meta.project_id}:`)
        ? input.slice(meta.project_id.length + 1)
        : input;
    const { root, key } = targetPath(
      source,
      policy.directories,
      policy.sandbox === 'danger-full-access',
    );
    if (root.remote) return posix.join(root.host, key);
    const path = join(root.host, key);
    if (!directory) return path;
    if (relative(path, realpathSync.native(path)) !== '' || !statSync(path).isDirectory())
      return null;
    return input;
  } catch {
    return null;
  }
}

export async function runFileAction(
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
    if (request.action === 'delete' && !sessionPreferences().nativeDelete) {
      const path = join(root.host, request.path);
      const checked = await runLocalFileAction(
        root.host,
        { action: 'stat', path: request.path },
        signal,
      );
      if (checked.error) return checked;
      signal.throwIfAborted();
      try {
        if (!lstatSync(path).isFile() || relative(path, realpathSync(path)) !== '')
          return { error: 'Only regular files can be deleted.' };
        await hostPorts().desktop.trash(path);
        return {};
      } catch {
        return { error: 'Recoverable deletion failed. Never fall back to permanent deletion.' };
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

function runLocalFileAction(
  directory: string,
  request: ScopedFileOperation,
  signal: AbortSignal,
): Promise<ScopedFileResponse> {
  return new Promise((resolve) => {
    const child = execFile(
      localSandboxHelper(),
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
) {
  const policy = resolvePolicy(meta);
  const unrestricted = policy.sandbox === 'danger-full-access';
  const { root, key } = targetPath(input, policy.directories, unrestricted);
  const result = await runFileAction(
    root,
    { action, path: key, limit: MAX_IMAGE_BYTES },
    signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
    unrestricted,
  );
  if (result.error) throw new Error(result.error);
  return result;
}

export type CommandInspection = Pick<
  ScopedFileOperation,
  | 'pattern'
  | 'glob'
  | 'maxDepth'
  | 'filesOnly'
  | 'skipHidden'
  | 'offset'
  | 'limit'
  | 'byteOffset'
  | 'lineOffset'
  | 'lineLimit'
> & { action: 'read' | 'ls' | 'find' | 'grep' | 'stat' };

export function inspectCommandPath(
  directories: ScopedDirectory[],
  input: string,
  request: CommandInspection,
  signal: AbortSignal,
  full = false,
): Promise<ScopedFileResponse> {
  const privateDirectories = [
    { host: hostPorts().paths.userData() },
    { host: hostPorts().paths.storage() },
    { host: documentJobsDirectory() },
  ];
  if (
    absoluteLocalPath(input) &&
    !insideDirectories(input, directories) &&
    insideDirectories(input, privateDirectories)
  )
    return Promise.resolve({ error: 'Access to this protected path is not permitted.' });
  if (
    !full &&
    !directories[0]?.remote &&
    absoluteLocalPath(input) &&
    !insideDirectories(input, directories)
  )
    return externalRead(input, request.action, request.limit ?? MAX_IMAGE_BYTES, signal, request);
  try {
    const { root, key } = targetPath(input, directories, full);
    const excludedPaths =
      root.external && !root.remote
        ? privateDirectories
            .map(({ host }) => relative(root.host, host).replaceAll('\\', '/'))
            .filter((path) => path && !isAbsolute(path) && path !== '..' && !path.startsWith('../'))
        : undefined;
    return runFileAction(
      root,
      { limit: MAX_IMAGE_BYTES, ...request, path: key, excludedPaths },
      signal,
      full,
    );
  } catch (error) {
    return Promise.resolve({ error: error instanceof Error ? error.message : String(error) });
  }
}

function sessionReadDirectories(meta: SessionRow, directories: ScopedDirectory[]) {
  const owner = ownerRow(meta);
  return [
    ...directories,
    { host: join(hostPorts().paths.storage(), 'workspace') },
    { host: commandOutputDirectory(owner.id) },
    { host: taskOutputDirectory(owner.id) },
    { host: documentJobsDirectory(owner.id) },
  ];
}

export async function assertSessionPathAccess(
  sessionId: string,
  path: string,
  access: 'read' | 'write' = 'read',
) {
  const meta = row(sessionId);
  const policy = resolvePolicy(meta);
  if (
    access === 'write' &&
    permissionGates.file(policy.mode, {
      action: 'write',
      remote: Boolean(policy.directories[0]?.remote),
    }) === 'deny'
  )
    throw new Error('Workspace changes are unavailable in plan mode.');
  const directories =
    access === 'read'
      ? sessionReadDirectories(meta, policy.directories)
      : [...policy.directories, { host: join(hostPorts().paths.storage(), 'workspace') }];
  if (access === 'write' && !insideDirectories(path, directories) && externalPathPolicy(true)(path))
    throw new Error('Access to this protected path is not permitted.');
  const result = await inspectCommandPath(
    directories,
    path,
    { action: 'stat' },
    new AbortController().signal,
    policy.sandbox === 'danger-full-access',
  );
  if (result.error) throw new Error(result.error);
}

const textResult = (text: string, isError = false) => ({
  content: [{ type: 'text' as const, text }],
  details: undefined,
  ...(isError ? { isError: true } : {}),
});

function listResult({ entries = [], limited = false, nextOffset }: ScopedFileResponse) {
  return textResult(
    JSON.stringify({ entries, limited, ...(nextOffset && { next: { offset: nextOffset } }) }),
  );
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

export function downloadTool(
  meta: SessionRow,
  mode: ExecutionMode,
  checkInstructions?: CheckProjectInstructions,
): ToolDefinition | null {
  const publicRouting = webRouting[mode] === 'public';
  const policy = resolvePolicy(meta, mode);
  const { directories } = policy;
  const unrestricted = policy.sandbox === 'danger-full-access';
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
          const response = publicRouting
            ? await fetchPublicWebPage(url, options)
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
            unrestricted,
          );
          return result.error ? textResult(result.error, true) : textResult(`${root.host}/${key}`);
        } catch {
          return textResult('Unable to download or save the file.', true);
        }
      });
    },
  };
}

function pagedReadTool(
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
                {
                  type: 'object',
                  properties: { inspect: { type: 'object' } },
                  required: ['inspect'],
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
        inspect: fileInspectionParameters,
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
    async execute(
      id,
      params: ReadToolInput & { byteOffset?: number; inspect?: FileInspection },
      signal,
      onUpdate,
      context,
    ) {
      const cancellation = signal ?? new AbortController().signal;
      if (cancellation.aborted) return textResult('The operation was cancelled.', true);
      if (params.inspect) {
        if (
          params.offset !== undefined ||
          params.byteOffset !== undefined ||
          params.limit !== undefined
        )
          return textResult('Use inspect.offset and inspect.limit without raw page options.', true);
        const result = await readFile(
          params.path,
          { action: 'read', byteOffset: 0, limit: MAX_IMAGE_BYTES },
          cancellation,
          context?.cwd || cwd,
        );
        if (result.error) return textResult(result.error, true);
        if (result.nextByteOffset || result.nextOffset || result.limited)
          return textResult(
            'File exceeds the inspection limit. Use raw read ranges or grep.',
            true,
          );
        cancellation.throwIfAborted();
        try {
          return inspectFile(
            params.path,
            Buffer.from(result.data ?? '', 'base64'),
            params.inspect,
            context?.model?.contextWindow ?? 65536,
          );
        } catch (error) {
          return textResult(
            error instanceof Error ? error.message : 'Unable to inspect this file.',
            true,
          );
        }
      }
      const extensionMime = imageMimeOf(params.path);
      let fullFile = Boolean(extensionMime && extensionMime !== 'image/svg+xml');
      const range =
        params.byteOffset == null
          ? { lineOffset: params.offset ?? 1, lineLimit: params.limit ?? pi.DEFAULT_MAX_LINES }
          : { byteOffset: params.byteOffset };
      const readText = () =>
        readFile(
          params.path,
          {
            action: 'read',
            limit: hasDeadline('RUN_CODE_TIMEOUT') ? MAX_PROGRAM_READ_BYTES : MAX_READ_BYTES,
            ...range,
          },
          cancellation,
          context?.cwd || cwd,
        );
      const readImage = () =>
        readFile(
          params.path,
          { action: 'read', limit: MAX_IMAGE_BYTES },
          cancellation,
          context?.cwd || cwd,
        );
      let result = await (fullFile ? readImage() : readText());
      if (result.error) return textResult(result.error, true);
      const firstPage =
        params.byteOffset == null ? (params.offset ?? 1) === 1 : params.byteOffset === 0;
      let bytes = Buffer.from(result.data ?? '', 'base64');
      if (!fullFile && firstPage && imageMimeOfBytes(bytes)) {
        result = await readImage();
        if (result.error) return textResult(result.error, true);
        bytes = Buffer.from(result.data ?? '', 'base64');
        fullFile = true;
      }
      const mime = fullFile ? imageMimeOfBytes(bytes) : undefined;
      if (mime) {
        const imageReader = pi.createReadToolDefinition(cwd, {
          operations: {
            access: async () => cancellation.throwIfAborted(),
            readFile: async () => bytes,
            detectImageMimeType: async () => mime,
          },
        });
        return imageReader.execute(id, { path: 'image' }, cancellation, onUpdate, context);
      }
      if (fullFile) {
        result = await readText();
        if (result.error) return textResult(result.error, true);
        bytes = Buffer.from(result.data ?? '', 'base64');
      }
      if (
        !isTextContent(bytes, Boolean(result.nextByteOffset || result.nextOffset || result.limited))
      )
        return textResult('The file is binary, not a supported image or UTF-8 text.', true);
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
  const policy = resolvePolicy(meta, mode);
  const { directories } = policy;
  const unrestricted = policy.sandbox === 'danger-full-access';
  const remote = Boolean(directories[0]?.remote);
  const readOnly =
    permissionGates.file(mode, {
      action: 'write',
      remote,
    }) === 'deny';
  const readableDirectories = sessionReadDirectories(meta, directories);
  const cwd = directories[0]?.host ?? commandOutputDirectory(owner.id);
  const fileKey = (path: string) => {
    const full = fullAccess(meta);
    try {
      if (
        !full &&
        directories.length &&
        !directories[0]?.remote &&
        absoluteLocalPath(path) &&
        !insideDirectories(path, directories)
      )
        return realpathSync.native(path);
      const { root, key } = targetPath(path, readableDirectories, full);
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
      await checkInstructions?.([path], signal);
      return inspectCommandPath(readableDirectories, path, request, signal, unrestricted);
    },
  );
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
      if (action === 'ls' || action === 'find' || action === 'grep') {
        const input = params.path ?? '.';
        const result = await inspectCommandPath(
          readableDirectories,
          input,
          {
            action,
            pattern: params.pattern,
            ...(params.limit !== undefined && { limit: params.limit }),
            ...(params.offset !== undefined && { offset: params.offset }),
          },
          cancellation,
          unrestricted,
        );
        if (result.error) return textResult(result.error, true);
        if (action === 'ls') return listResult(result);
        const { root } = targetPath(input, readableDirectories, true);
        const prefix = root.host.replaceAll('\\', '/').replace(/\/$/, '');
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
            ...(result.nextOffset && { next: { offset: result.nextOffset } }),
            ...(result.skippedFiles && { skippedFiles: result.skippedFiles }),
          }),
        );
      }
      if (
        params.path &&
        insideDirectories(params.path, readableDirectories) &&
        !insideDirectories(params.path, directories)
      )
        return textResult('Saved task output is read-only.', true);
      const externalPath =
        params.path &&
        !directories[0]?.remote &&
        absoluteLocalPath(params.path) &&
        !insideDirectories(params.path, directories)
          ? params.path
          : undefined;
      const decision = permissionGates.file(mode, {
        action,
        remote,
        external: Boolean(externalPath),
      });
      const externalApprovalPath = decision === 'ask' ? externalPath : undefined;
      let target: ReturnType<typeof targetPath>;
      let operation: typeof action | 'create' = action;
      if (externalApprovalPath) {
        const protectedPath = externalPathPolicy(true);
        try {
          if (protectedPath(externalApprovalPath) || /[\\/]$/.test(externalApprovalPath))
            throw new Error();
          const directory = realpathSync.native(dirname(externalApprovalPath));
          const key = basename(externalApprovalPath);
          const path = join(directory, key);
          if (!absoluteLocalPath(directory) || protectedPath(path)) throw new Error();
          const current = lstatSync(path, { throwIfNoEntry: false });
          if (action === 'mkdir') {
            if (current?.isDirectory()) return textResult(externalApprovalPath);
            if (current) throw new Error();
          } else if (!current && action === 'write') operation = 'create';
          else if (!current?.isFile() || protectedPath(realpathSync.native(path)))
            throw new Error();
          target = { root: { host: directory, external: true }, key };
        } catch {
          return textResult('The external path is unavailable or not writable.', true);
        }
      } else {
        try {
          target = targetPath(params.path ?? '.', directories, unrestricted);
        } catch {
          return textResult('The path is outside the current workspace.', true);
        }
      }
      const { root, key } = target;
      const visible = root.external
        ? params.path!
        : key === '.'
          ? root.host
          : `${root.host}/${key}`;
      const content = action === 'edit' ? params.newText : params.content;
      if (
        Buffer.byteLength(content ?? '') > MAX_IMAGE_BYTES ||
        Buffer.byteLength(params.oldText ?? '') > MAX_IMAGE_BYTES ||
        key === '.'
      )
        return textResult(
          externalApprovalPath
            ? 'Content is limited to 5 MB.'
            : 'Choose a named file. Content is limited to 5 MB.',
          true,
        );
      if (decision === 'ask') {
        const approvalContext = { session: owner.id, signal: cancellation };
        let request: ApprovalRequest;
        if (externalApprovalPath) {
          const create = operation === 'create' || operation === 'mkdir';
          const directory = root.host;
          request = {
            ...approvalContext,
            kind: 'tool',
            title: create
              ? '在外部目录新建'
              : action === 'delete'
                ? '删除外部文件'
                : '修改外部文件',
            fields: [
              { label: '路径', value: join(directory, key) },
              ...(params.oldText === undefined ? [] : [{ label: '替换前', value: params.oldText }]),
              ...(content === undefined ? [] : [{ label: '内容', value: content }]),
            ],
            ...(canRememberFileApproval(operation, true) && {
              grant: {
                keys: [
                  `auto-create-entry:${process.platform === 'win32' ? directory.toLowerCase() : directory}`,
                ],
                label: `在 ${directory} 新建文件或文件夹`,
              },
            }),
          };
        } else {
          const executor = root.remote ? targetKey(root.remote) : 'local';
          const parent = posix.dirname(key);
          const directory = parent === '.' ? root.host : `${root.host}/${parent}`;
          const verb = {
            write: '写入文件',
            edit: '编辑文件',
            mkdir: '创建目录',
            delete: '删除文件',
          }[action];
          request = {
            ...approvalContext,
            kind: 'file',
            action,
            path: root.remote
              ? `${root.remote.host}: ${posix.join(root.host, key)}`
              : join(root.host, key),
            oldText: params.oldText,
            content,
            ...(canRememberFileApproval(action, false) && {
              grant: {
                keys: ['file-operation:' + JSON.stringify([executor, root.host, key, action])],
                label: `${verb} ${visible}`,
                directory: {
                  key:
                    'directory-operation:' + JSON.stringify([executor, root.host, parent, action]),
                  label: `在 ${directory} 中${verb}（仅直属条目）`,
                },
              },
            }),
          };
        }
        const approval = await requestApproval(request);
        if (!approval.approved)
          return textResult(deniedMessage('File operation not approved', approval), true);
        cancellation.throwIfAborted();
      }
      const result = await runFileAction(
        root,
        {
          action: operation,
          path: key,
          content,
          oldText: params.oldText,
          pattern: params.pattern,
          writable: true,
        },
        cancellation,
        unrestricted,
      );
      if (result.error) return textResult(result.error, true);
      return textResult(visible);
    },
  });
  const path = { type: 'string' };
  const string = { type: 'string' };
  const limit = { type: 'integer', minimum: 1, maximum: 200 };
  const listLimit = { type: 'integer', minimum: 1, maximum: 1000 };
  const offset = { type: 'integer', minimum: 0 };
  const parameters = (properties: Record<string, object>, required: string[]) =>
    ({ type: 'object', properties, required }) as unknown as ToolDefinition['parameters'];
  const tools = [
    read,
    createTool(
      'ls',
      'List directory entries sorted by name, up to 1,000 per call. Local sessions also accept absolute local paths. When the result carries next, call again with that offset to read on.',
      parameters({ path, limit: listLimit, offset }, []),
    ),
    createTool(
      'find',
      'Find names by glob pattern in workspace directories, ordinary local external directories, or this session’s saved output directory. Protected paths are excluded. At most 200 matches are returned; when the result carries next, call again with that offset to read on. limited without next means some content was not searched or returned.',
      parameters({ path, pattern: string, limit, offset }, ['pattern']),
    ),
    createTool(
      'grep',
      'Find text matching a regular expression in workspace files, ordinary local external paths, or this session’s saved logs. Protected paths are excluded. At most 200 matches are returned; when the result carries next, call again with that offset to read on. limited without next means some content was not searched or returned.',
      parameters({ path, pattern: string, limit, offset }, ['pattern']),
    ),
  ];
  if (!readOnly && directories.length) {
    const nativeWrite = pi.createWriteToolDefinition(cwd);
    tools.push(
      {
        ...nativeWrite,
        ...createTool(
          'write',
          'Write a file, creating it or fully replacing one. For a partial change, use edit.',
          nativeWrite.parameters,
        ),
      } as ToolDefinition,
      createTool(
        'edit',
        'Replace one exact occurrence of oldText in a file. oldText must match the file exactly, including indentation, and appear only once.',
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
