import { t as i18nT } from '../../protocol/i18n';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { StoredFile } from './changes';

const execute = promisify(execFile);
const STORED_BYTE_LIMIT = 5 * 1024 * 1024;
const COMMIT_FORMAT = '--format=%x1e%H%x1f%P%x1f%aN%x1f%aE%x1f%ct%x1f%B%x1f';
const githubRemote = /^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+)\/(.+?)(?:\.git)?\/?$/;

type GitFileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface GitFile {
  path: string;
  oldPath?: string;
  status: GitFileStatus;
}

export interface GitCommit {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  at: string;
  message: string;
  file?: GitFile;
}

export interface GitRepository {
  root: string;
  prefix: string;
}

async function git(cwd: string, args: string[], input?: Buffer, timeout = 15_000): Promise<Buffer> {
  const child = execute('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'buffer',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  });
  child.child.stdin?.on('error', () => {});
  child.child.stdin?.end(input ?? '');
  return (await child).stdout;
}

const text = (output: Buffer) => output.toString('utf8');

export async function gitRepository(directory: string): Promise<GitRepository | null> {
  try {
    const [root, prefix] = text(
      await git(directory, ['rev-parse', '--show-toplevel', '--show-prefix']),
    ).split('\n');
    return { root: root!, prefix: prefix ?? '' };
  } catch {
    return null;
  }
}

export async function gitHead(directory: string): Promise<string | null> {
  try {
    return text(await git(directory, ['rev-parse', '--verify', '--quiet', 'HEAD'])).trim();
  } catch {
    return null;
  }
}

const statusOf = (letter: string): GitFileStatus =>
  letter === 'A'
    ? 'added'
    : letter === 'D'
      ? 'deleted'
      : letter.startsWith('R')
        ? 'renamed'
        : 'modified';

function parseFiles(raw: string): GitFile[] {
  const parts = raw
    .replace(/^\0?\n?/, '')
    .split('\0')
    .filter(Boolean);
  const files: GitFile[] = [];
  for (let index = 0; index < parts.length;) {
    const letter = parts[index++]!;
    if (letter.startsWith('R') || letter.startsWith('C')) {
      const oldPath = parts[index++]!;
      files.push({ path: parts[index++]!, oldPath, status: statusOf(letter) });
    } else files.push({ path: parts[index++]!, status: statusOf(letter) });
  }
  return files;
}

function parseCommits(output: Buffer): { commit: GitCommit; trailing: string }[] {
  return text(output)
    .split('\x1e')
    .slice(1)
    .map((record) => {
      const cut = record.lastIndexOf('\x1f');
      const [hash, parents, author, email, seconds, ...message] = record
        .slice(0, cut)
        .split('\x1f');
      return {
        commit: {
          hash: hash!,
          parents: parents ? parents.split(' ') : [],
          author: author!,
          email: email!,
          at: new Date(Number(seconds) * 1000).toISOString(),
          message: message.join('\x1f').trim(),
        },
        trailing: record.slice(cut + 1),
      };
    });
}

export async function gitLog(
  directory: string,
  repository: GitRepository,
  path: string | null,
  limit: number,
): Promise<{ commits: GitCommit[]; hasMore: boolean }> {
  if (!(await gitHead(directory))) return { commits: [], hasMore: false };
  const args = ['log', '-z', COMMIT_FORMAT, `-n${limit + 1}`];
  const output = await git(
    directory,
    path === null
      ? [...args, '--', '.']
      : [...args, '--follow', '--name-status', '--', `:(top,literal)${repository.prefix}${path}`],
  );
  const commits = parseCommits(output).map(({ commit, trailing }) =>
    path === null ? commit : { ...commit, file: parseFiles(trailing)[0] },
  );
  return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
}

async function gitTracking(directory: string) {
  const [name, remotes] = await Promise.all([
    git(directory, ['branch', '--show-current']),
    git(directory, ['remote']),
  ]);
  const remoteNames = text(remotes).trim().split('\n').filter(Boolean);
  const branch = text(name).trim() || null;
  if (!branch) return { branch, remoteNames, upstream: null };
  const refs = await git(directory, [
    'for-each-ref',
    '--format=%(refname)%09%(upstream:remotename)%09%(upstream:remoteref)%09%(upstream:track,nobracket)',
    `refs/heads/${branch}`,
  ]);
  const [, remote, ref, track = ''] = text(refs).split('\n')[0]!.split('\t');
  const upstream =
    remote && ref?.startsWith('refs/heads/')
      ? {
          remote,
          branch: ref.slice('refs/heads/'.length),
          ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
          behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
          gone: track === 'gone',
        }
      : null;
  return { branch, remoteNames, upstream };
}

export async function syncGitBranch(
  directory: string,
  action:
    | { kind: 'fetch' }
    | { kind: 'pull' | 'push' | 'publish'; branch: string; remote: string; target: string },
) {
  let args: string[];
  if (action.kind === 'fetch') args = ['fetch', '--all'];
  else {
    const { branch, remoteNames, upstream } = await gitTracking(directory);
    const { remote, target, kind } = action;
    if (
      !branch ||
      branch !== action.branch ||
      !remoteNames.includes(remote) ||
      (kind === 'publish'
        ? upstream || target !== branch
        : upstream?.remote !== remote || upstream.branch !== target)
    )
      throw new Error(i18nT('core.the_current_branch_or'));
    const destination = `refs/heads/${target}`;
    args =
      kind === 'pull'
        ? ['pull', '--ff-only', '--no-rebase', '--', remote, destination]
        : [
            'push',
            ...(kind === 'publish' ? ['--set-upstream'] : []),
            '--',
            remote,
            `refs/heads/${branch}:${destination}`,
          ];
  }
  try {
    await git(directory, args, undefined, 120_000);
  } catch (cause) {
    const detail =
      cause instanceof Error && 'stderr' in cause
        ? String(cause.stderr)
            .trim()
            .replace(/(https?:\/\/)[^\s/]+@/gi, '$1')
        : '';
    if (detail.includes('Not possible to fast-forward'))
      throw new Error(i18nT('core.the_branch_has_forked'));
    throw new Error(detail || i18nT('core.the_git_operation_is'));
  }
}

interface GitGraphCommit extends GitCommit {
  current: boolean;
  branches: string[];
  remotes: string[];
  tags: string[];
}

const graphs = new Map<
  string,
  { key: string; graph: { commits: GitGraphCommit[]; hasMore: boolean } }
>();

export async function gitGraph(directory: string, limit: number, allBranches: boolean) {
  const [head, refs, tracking] = await Promise.all([
    gitHead(directory),
    git(directory, [
      'for-each-ref',
      '--format=%(objectname) %(refname) %(symref)',
      'refs/heads',
      'refs/remotes',
      'refs/tags',
    ])
      .then(text)
      .catch(() => null),
    gitTracking(directory),
  ]);
  if (refs === null) throw new Error(i18nT('core.unable_to_read_git'));
  const remoteHeads = new Map<string, string>();
  for (const [, remote, target] of refs.matchAll(
    / refs\/remotes\/(\S+)\/HEAD refs\/remotes\/\1\/(\S+)/g,
  )) {
    remoteHeads.set(remote!, target!);
  }
  const defaultBranch =
    remoteHeads.get(tracking.upstream?.remote ?? 'origin') ??
    remoteHeads.get('origin') ??
    remoteHeads.values().next().value ??
    (/ refs\/(?:heads|remotes\/[^/]+)\/main /.test(refs) ? 'main' : 'master');
  const info = { ...tracking, head, defaultBranch };
  if (!head && !allBranches) return { ...info, commits: [], hasMore: false };
  const key = `${limit}\0${allBranches}\0${head}\0${refs}`;
  const cached = graphs.get(directory);
  if (cached?.key === key) return { ...info, ...cached.graph };
  const output = await git(directory, [
    'log',
    '--topo-order',
    '--parents',
    '--decorate=full',
    '--decorate-refs=refs/heads/*',
    '--decorate-refs=refs/remotes/*',
    '--decorate-refs=refs/tags/*',
    `${COMMIT_FORMAT}%D`,
    `-n${limit + 1}`,
    ...(head ? [head] : []),
    ...(allBranches ? ['--branches', '--remotes', '--tags'] : []),
    '--',
  ]);
  const records = parseCommits(output);
  const commits = records.slice(0, limit).map(({ commit, trailing }) => {
    const branches: string[] = [];
    const remotes: string[] = [];
    const tags: string[] = [];
    for (const ref of trailing.trim().split(', ')) {
      if (ref.startsWith('tag: refs/tags/')) tags.push(ref.slice('tag: refs/tags/'.length));
      if (ref.startsWith('refs/heads/')) branches.push(ref.slice('refs/heads/'.length));
      if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD'))
        remotes.push(ref.slice('refs/remotes/'.length));
    }
    return { ...commit, current: commit.hash === head, branches, remotes, tags };
  });
  const graph = { commits, hasMore: records.length > limit };
  graphs.set(directory, { key, graph });
  return { ...info, ...graph };
}

type CommitAction =
  | { kind: 'checkout' | 'track' | 'branch' | 'delete' | 'tag'; name: string }
  | { kind: 'detach' }
  | { kind: 'pick'; mainline?: number };

export async function applyCommitAction(directory: string, hash: string, action: CommitAction) {
  if ('name' in action) {
    const prefix = action.kind === 'tag' ? 'tags' : action.kind === 'track' ? 'remotes' : 'heads';
    const ref = `refs/${prefix}/${action.name}`;
    if (action.name.startsWith('-') || action.name === 'HEAD')
      throw new Error(i18nT('core.invalid_name'));
    await git(directory, ['check-ref-format', ref]);
    if (action.kind === 'checkout' || action.kind === 'delete' || action.kind === 'track') {
      const tip = text(await git(directory, ['rev-parse', '--verify', ref])).trim();
      if (tip !== hash) throw new Error(i18nT('core.the_branch_location_has'));
    }
  }
  switch (action.kind) {
    case 'checkout':
      await git(directory, ['switch', '--no-guess', '--', action.name]);
      break;
    case 'track':
      await git(directory, ['switch', '--track', '--', `refs/remotes/${action.name}`]);
      break;
    case 'detach':
      await git(directory, ['switch', '--detach', hash]);
      break;
    case 'branch':
      await git(directory, ['switch', '-c', action.name, hash]);
      break;
    case 'delete':
      await git(directory, ['branch', '-d', '--', action.name]);
      break;
    case 'tag':
      await git(directory, ['tag', '--', action.name, hash]);
      break;
    case 'pick':
      await git(
        directory,
        ['cherry-pick', ...(action.mainline ? ['-m', String(action.mainline)] : []), hash],
        undefined,
        120_000,
      );
      break;
  }
}

export async function comparisonBase(
  directory: string,
  hash: string,
  ref: string,
  mergeBase: boolean,
) {
  const base = text(
    await git(directory, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]),
  ).trim();
  return mergeBase ? text(await git(directory, ['merge-base', base, hash])).trim() : base;
}

export async function gitCommit(directory: string, hash: string, base?: string) {
  const [record] = parseCommits(
    await git(directory, [
      'show',
      '-z',
      COMMIT_FORMAT,
      ...(base ? ['--no-patch'] : ['--name-status']),
      '-M',
      '--diff-merges=first-parent',
      hash,
      '--',
    ]),
  );
  if (!record) throw new Error(i18nT('core.this_commit_cannot_be'));
  const files = base
    ? text(await git(directory, ['diff', '--name-status', '-z', '-M', base, hash, '--']))
    : record.trailing;
  const summary = text(
    await git(
      directory,
      base
        ? ['diff', '--shortstat', base, hash, '--']
        : ['show', '--format=', '--shortstat', '--diff-merges=first-parent', hash],
    ),
  );
  const count = (pattern: RegExp) => Number(pattern.exec(summary)?.[1] ?? 0);
  return {
    commit: record.commit,
    files: parseFiles(files),
    stats: {
      files: count(/(\d+) files? changed/),
      insertions: count(/(\d+) insertions?\(\+\)/),
      deletions: count(/(\d+) deletions?\(-\)/),
    },
  };
}

export async function gitFileAt(
  directory: string,
  hash: string,
  repositoryPath: string,
): Promise<StoredFile | null> {
  try {
    const [line] = text(
      await git(directory, ['ls-tree', '-z', '--long', '--full-tree', hash, '--', repositoryPath]),
    ).split('\0');
    if (!line) return null;
    const [modeText, type, objectId, size] = line.split(/\s+/);
    const bytes = Number(size);
    if (type !== 'blob' || !objectId || Number.isNaN(bytes)) return null;
    const mode = modeText === '100755' && process.platform !== 'win32' ? 0o755 : 0o644;
    if (bytes > STORED_BYTE_LIMIT)
      return { bytes, mode, fingerprint: `git:${objectId}`, content: null };
    const content = await git(directory, ['cat-file', '--filters', `${hash}:${repositoryPath}`]);
    return {
      bytes: content.length,
      mode,
      fingerprint: createHash('sha256').update(content).digest('hex'),
      content,
    };
  } catch {
    return null;
  }
}

export async function gitBlobId(directory: string, repositoryPath: string, content: Buffer) {
  return text(
    await git(directory, ['hash-object', `--path=${repositoryPath}`, '--stdin'], content),
  ).trim();
}

export async function gitHeadBlobId(directory: string, repositoryPath: string) {
  try {
    return text(
      await git(directory, ['rev-parse', '--verify', '--quiet', `HEAD:${repositoryPath}`]),
    ).trim();
  } catch {
    return null;
  }
}

export async function gitDirtyPaths(directory: string, repository: GitRepository) {
  const output = text(
    await git(directory, [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--no-renames',
      '--',
      '.',
    ]),
  );
  return output
    .split('\0')
    .filter(Boolean)
    .flatMap((line) => {
      const path = line.slice(3);
      return path.startsWith(repository.prefix) ? [path.slice(repository.prefix.length)] : [];
    });
}

export async function gitLastCommitTimes(
  directory: string,
  repository: GitRepository,
  since: number,
) {
  const times = new Map<string, number>();
  if (!(await gitHead(directory))) return times;
  const output = await git(directory, [
    'log',
    '-z',
    '--name-only',
    '--format=%x1e%ct',
    `--since=${Math.floor(since / 1000)}`,
    'HEAD',
    '--',
    '.',
  ]);
  for (const record of text(output).split('\x1e').slice(1)) {
    const [seconds, ...paths] = record.split('\0');
    for (const path of paths) {
      const name = path.replace(/^\n/, '');
      if (!name.startsWith(repository.prefix)) continue;
      const resource = name.slice(repository.prefix.length);
      if (!times.has(resource)) times.set(resource, Number(seconds) * 1000);
    }
  }
  return times;
}

export async function githubCommitUrl(directory: string, hash: string): Promise<string | null> {
  const remotes = new Map<string, string>();
  for (const line of text(await git(directory, ['remote', '-v'])).split('\n')) {
    const [name, url, kind] = line.split(/\s+/);
    if (name && url && kind === '(fetch)') remotes.set(name, url);
  }
  const preferred = ['upstream', 'origin', ...remotes.keys()];
  for (const name of preferred) {
    const match = githubRemote.exec(remotes.get(name) ?? '');
    if (match) return `https://github.com/${match[1]}/${match[2]}/commit/${hash}`;
  }
  return null;
}
