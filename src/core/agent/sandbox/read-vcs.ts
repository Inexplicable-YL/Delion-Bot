import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, posix } from 'node:path';
import { helperSession, type ScopedCommandResult } from '../../remote/helper';
import { shellQuote } from '../../remote/transport';
import { literalCommands } from './command-names';
import { maxCommandOutputBytes } from './command-output';
import type { ScopedDirectory } from './mode';

const gitFlags = {
  status:
    /^(?:-s|-b|-sb|-bs|--short|--branch|--porcelain(?:=v[12])?|--(?:untracked-files|ignored)(?:=(?:no|normal|all|traditional|matching))?|--show-stash|-u(?:no|normal|all)?)$/,
  diff: /^(?:-[pUw]|-U\d+|--(?:cached|staged|stat|shortstat|numstat|name-only|name-status|patch|no-patch|summary|check|exit-code|quiet|no-renames|no-ext-diff|no-textconv|ignore-space-change|ignore-all-space|word-diff))$/,
  log: /^(?:-[0-9]+|-n|-p|-q|--(?:oneline|stat|name-only|name-status|graph|decorate|all|no-merges|first-parent|reverse|patch|no-patch|no-ext-diff|no-textconv|follow)|--(?:max-count|since|until|author|grep)=[^\r\n]+)$/,
  show: /^(?:-[pq]|--(?:oneline|stat|name-only|name-status|patch|no-patch|summary|no-ext-diff|no-textconv))$/,
  branch:
    /^(?:-[alrv]+|-vv|--(?:all|list|remotes|verbose|show-current|no-color)|--(?:contains|merged|no-merged)(?:=[\w./~-]+)?)$/,
  tag: /^(?:-l|-n\d*|--list|--(?:contains|merged|no-merged)(?:=[\w./~-]+)?)$/,
  'rev-parse':
    /^(?:--(?:verify|short(?:=\d+)?|abbrev-ref|show-toplevel|show-prefix|is-inside-work-tree|git-dir|show-object-format))$/,
  'ls-files':
    /^(?:-[cosmtdu]+|--(?:cached|others|exclude-standard|modified|deleted|stage|unmerged|full-name|deduplicate))$/,
  'ls-tree': /^(?:-[rdtl]+|--(?:name-only|name-status|full-tree|full-name|long))$/,
  'cat-file': /^-[tsep]$/,
  'rev-list':
    /^(?:-\d+|--(?:all|branches|tags|remotes|count|left-right|first-parent|no-merges|max-count=\d+))$/,
  'for-each-ref': /^(?:--count=\d+|--sort=-?[\w:]+)$/,
  'show-ref': /^(?:--(?:head|heads|branches|tags|verify|quiet|dereference))$/,
  describe: /^(?:--(?:tags|always|all|long|exact-match|abbrev=\d+))$/,
  blame:
    /^(?:-[lepws]|-L|--(?:line-porcelain|porcelain|show-email|show-name|show-number|date=[\w-]+))$/,
  grep: /^(?:-[inlcvwF]+|-e|--(?:line-number|ignore-case|files-with-matches|count|fixed-strings|cached|word-regexp))$/,
};
const diffCommands = new Set(['diff', 'log', 'show']);
const repository = /^(?:github\.com\/)?[\w-]+\/[\w.-]+$/;
const ghOperation = (positionals: number, options: string) => ({
  positionals,
  options: new Set(options.split(' ')),
});
const ghOperations = {
  'pr list': ghOperation(
    0,
    '-R= --repo= --app= -a= --assignee= -A= --author= -B= --base= -H= --head= -q= --jq= --json= -l= --label= -L= --limit= -S= --search= -s= --state=',
  ),
  'pr view': ghOperation(1, '-R= --repo= -c --comments -q= --jq= --json='),
  'pr status': ghOperation(0, '-R= --repo= -c --conflict-status -q= --jq= --json='),
  'pr checks': ghOperation(1, '-R= --repo= -i= --interval= -q= --jq= --json= --required --watch'),
  'pr diff': ghOperation(1, '-R= --repo= -e= --exclude= --patch --name-only'),
  'issue list': ghOperation(
    0,
    '-R= --repo= --app= -a= --assignee= -A= --author= -q= --jq= --json= -l= --label= -L= --limit= -S= --search= -s= --state=',
  ),
  'issue view': ghOperation(1, '-R= --repo= -c --comments -q= --jq= --json='),
  'issue status': ghOperation(0, '-R= --repo= -q= --jq= --json='),
  'run list': ghOperation(
    0,
    '-R= --repo= -a --all -b= --branch= -c= --commit= --created= -e= --event= -q= --jq= --json= -L= --limit= -s= --status= -u= --user= -w= --workflow=',
  ),
  'run view': ghOperation(
    1,
    '-R= --repo= -a= --attempt= --exit-status -j= --job= -q= --jq= --json= --log --log-failed -v --verbose',
  ),
  'workflow list': ghOperation(0, '-R= --repo= -a --all -q= --jq= --json= -L= --limit='),
  'workflow view': ghOperation(1, '-R= --repo= -r= --ref= -y --yaml'),
  'repo list': ghOperation(
    1,
    '--archived --fork -q= --jq= --json= -l= --language= -L= --limit= --no-archived --source --topic= --visibility=',
  ),
  'repo view': ghOperation(1, '-b= --branch= -q= --jq= --json='),
  'release list': ghOperation(
    0,
    '-R= --repo= --exclude-drafts --exclude-pre-releases -q= --jq= --json= -L= --limit= -O= --order=',
  ),
  'release view': ghOperation(1, '-R= --repo= -q= --jq= --json='),
  'cache list': ghOperation(
    0,
    '-R= --repo= -q= --jq= --json= -k= --key= -L= --limit= -O= --order= -r= --ref= -S= --sort=',
  ),
  'label list': ghOperation(
    0,
    '-R= --repo= -q= --jq= --json= -L= --limit= --order= -S= --search= --sort=',
  ),
  'search repos': ghOperation(
    Infinity,
    '-q= --jq= --json= -L= --limit= --language= --license= --owner= --visibility= --created= --updated= --sort= --order=',
  ),
  'search issues': ghOperation(
    Infinity,
    '-R= --repo= --app= -q= --jq= --json= -L= --limit= --state= --author= --assignee= --label= --language= --owner= --visibility= --created= --updated= --closed= --sort= --order=',
  ),
  'search prs': ghOperation(
    Infinity,
    '-R= --repo= --app= -q= --jq= --json= -L= --limit= --state= --author= --assignee= --label= --language= --owner= --visibility= --created= --updated= --closed= --merged -B= --base= -H= --head= --sort= --order=',
  ),
  'search commits': ghOperation(
    Infinity,
    '-R= --repo= -q= --jq= --json= -L= --limit= --author= --committer= --hash= --owner= --sort= --order= --merge',
  ),
  'search code': ghOperation(
    Infinity,
    '-R= --repo= -q= --jq= --json= -L= --limit= --language= --extension= --filename= --match= --owner= --size=',
  ),
} satisfies Record<string, { positionals: number; options: Set<string> }>;
const githubURL =
  /^https:\/\/github\.com\/[\w-]+\/[\w.-]+(?:\/(?:issues|pull|actions\/runs)\/\d+)?\/?$/i;
const apiReadPath =
  /^(?:repos\/[\w-]+\/[\w.-]+(?:\/(?:issues|pulls|commits|branches|tags|releases)(?:\/[\w.-]+(?:\/(?:comments|files|reviews|commits|check-runs))?)?|\/actions\/(?:runs|workflows|jobs|artifacts)(?:\/\d+(?:\/(?:jobs|runs))?)?|\/(?:contents(?:\/[\w.%/-]+)?|contributors|languages|labels|milestones|topics|license|compare\/[\w.%.-]+))?|search\/(?:repositories|issues|commits|code|users|topics))(?:\?[^#]*)?$/;

function gitRead(args: string[], root: ScopedDirectory) {
  if (args[0] === '--no-pager') args.shift();
  if (args[0] === '-C' && ['.', root.host].includes(args[1] ?? '')) args.splice(0, 2);
  if (args[0] === '--no-pager') args.shift();
  const [command, ...options] = args;
  if ((command === '--version' || command === 'remote') && !options.length)
    return { args, filters: false };
  if (
    command === 'cat-file' &&
    (options.length !== 2 || !/^-[tsep]$/.test(options[0]!) || options[1]!.startsWith('-'))
  )
    return null;
  if (!command || !Object.hasOwn(gitFlags, command)) return null;
  const flags = gitFlags[command as keyof typeof gitFlags];
  let paths = false;
  let list = false;
  const operands = [];
  for (const arg of options) {
    if (!paths && arg === '--') {
      paths = true;
    } else if (!paths && arg.startsWith('-')) {
      list ||= arg === '--list' || arg === '-l';
      if (
        !flags.test(arg) &&
        !(
          ['log', 'show', 'for-each-ref', 'branch', 'tag'].includes(command) &&
          (/^--(?:format|pretty)=(?:(?:t?format:)?[^%]*%)/.test(arg) ||
            /^--pretty=(?:oneline|short|medium|full|fuller|reference|email|raw)$/.test(arg)) &&
          !/%G/.test(arg)
        )
      )
        return null;
    } else {
      if (arg.split(/[\\/]/).includes('..') || /^(?:[~/\\]|[a-z]:)/i.test(arg)) return null;
      operands.push(arg);
    }
  }
  if ((command === 'branch' || command === 'tag') && operands.length && !list) return null;
  const defaults =
    diffCommands.has(command) || command === 'blame' ? ['--no-ext-diff', '--no-textconv'] : [];
  if (command === 'grep') defaults.push('--no-textconv');
  if (command === 'diff' || command === 'status') defaults.push('--ignore-submodules=all');
  return {
    args: [command, ...defaults, ...options],
    filters: command === 'diff' || command === 'status' || command === 'blame',
  };
}

function ghRead(args: string[]) {
  if (args.length === 1 && args[0] === '--version') return true;
  if (args[0] === 'api') {
    const options = args.slice(1);
    const endpoint = options.findIndex(
      (arg) =>
        apiReadPath.test(arg) &&
        !arg
          .split('?')[0]!
          .split('/')
          .some((part) => part === '..' || part === '.'),
    );
    if (endpoint === -1) return false;
    options.splice(endpoint, 1);
    const rawFields = /^[a-z][\w-]*=/i;
    let explicitGet = false;
    let hasFields = false;
    for (let i = 0; i < options.length; i++) {
      const arg = options[i]!;
      const equals = arg.indexOf('=');
      const flag = equals < 0 ? arg : arg.slice(0, equals);
      if (flag === '-X' || flag === '--method') {
        if ((equals < 0 ? options[++i] : arg.slice(equals + 1)) !== 'GET') return false;
        explicitGet = true;
      } else if (['-f', '--raw-field', '-F', '--field'].includes(flag)) {
        const field = equals < 0 ? options[++i] : arg.slice(equals + 1);
        if (!field || !rawFields.test(field)) return false;
        if (['-F', '--field'].includes(flag) && /^[^=]*=@/.test(field)) return false;
        hasFields = true;
      } else if (flag === '-q' || flag === '--jq') {
        const query = equals < 0 ? options[++i] : arg.slice(equals + 1);
        if (!query || /\b(?:env|ENV)\b/.test(query)) return false;
      } else if (flag === '-H' || flag === '--header') {
        const header = equals < 0 ? options[++i] : arg.slice(equals + 1);
        if (!header || !/^(?:accept|x-github-api-version):[\t\x20-\x7e]+$/i.test(header))
          return false;
      } else if (!['--paginate', '--slurp', '--silent', '--include', '-i'].includes(arg))
        return false;
    }
    return !hasFields || explicitGet;
  }
  const operation = args.slice(0, 2).join(' ');
  if (!Object.hasOwn(ghOperations, operation)) return false;
  const spec = ghOperations[operation as keyof typeof ghOperations];
  let positionals = 0;
  for (let i = 2; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') return false;
    const assignment = arg.indexOf('=');
    const flag = assignment < 0 ? arg : arg.slice(0, assignment);
    if (arg.startsWith('-')) {
      if (spec.options.has(flag)) {
        if (assignment >= 0 && !['true', 'false'].includes(arg.slice(assignment + 1).toLowerCase()))
          return false;
        continue;
      }
      if (!spec.options.has(`${flag}=`)) return false;
      const value = assignment < 0 ? args[++i] : arg.slice(assignment + 1);
      if (!value || (assignment < 0 && value.startsWith('-'))) return false;
      if ((flag === '-R' || flag === '--repo') && !repository.test(value)) return false;
      if ((flag === '--jq' || flag === '-q') && /\b(?:env|ENV)\b/.test(value)) return false;
      continue;
    }
    positionals += 1;
    if (positionals > spec.positionals) return false;
    if (args[0] !== 'search' && /[:/\\]/.test(arg) && !githubURL.test(arg) && !repository.test(arg))
      return false;
  }
  return true;
}

const gitEnvironment = {
  GIT_OPTIONAL_LOCKS: '0',
  GIT_NO_LAZY_FETCH: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  GIT_CONFIG_COUNT: '0',
  GIT_CONFIG_PARAMETERS: '',
  GIT_TRACE: '0',
  GIT_TRACE2: '0',
  GIT_TRACE2_EVENT: '0',
  GIT_TRACE2_PERF: '0',
};
const gitConfig = [
  '--no-pager',
  '-c',
  'format.pretty=medium',
  '-c',
  'gpg.program=delion-readonly-no-gpg',
  '-c',
  'gpg.ssh.program=delion-readonly-no-gpg',
  '-c',
  'gpg.x509.program=delion-readonly-no-gpg',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'log.showSignature=false',
  '-c',
  'diff.submodule=short',
  '-c',
  'maintenance.auto=false',
];
const ghEnvironment = {
  GH_HOST: 'github.com',
  GH_REPO: '',
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
  GH_TELEMETRY: 'false',
  GH_PAGER: 'cat',
  GH_FORCE_TTY: '',
};

export function vcsReadCommand(tokens: string[], shell: 'bash' | 'cmd', root: ScopedDirectory) {
  const [name, ...args] = tokens;
  if (name === 'git' || (shell === 'cmd' && /^git(?:\.exe)?$/i.test(name!))) {
    const read = gitRead(args, root);
    return read && { program: 'git' as const, ...read };
  }
  if (name === 'gh' || (shell === 'cmd' && /^gh(?:\.exe)?$/i.test(name!)))
    return ghRead(args)
      ? {
          program: 'gh' as const,
          args: args[0] === 'api' ? ['api', '--hostname=github.com', ...args.slice(1)] : args,
          filters: false,
        }
      : null;
  return null;
}

export function vcsReadCommands(command: string, shell: 'bash' | 'cmd', root: ScopedDirectory) {
  const commands = literalCommands(command, shell);
  if (!commands || commands.length > 8) return null;
  const reads = [];
  for (const tokens of commands) {
    const read = vcsReadCommand(tokens, shell, root);
    if (!read) return null;
    reads.push(read);
  }
  return reads;
}

async function runVcsProgram(
  program: 'git' | 'gh',
  args: string[],
  root: ScopedDirectory,
  signal: AbortSignal,
  limit = maxCommandOutputBytes,
): Promise<ScopedCommandResult> {
  signal.throwIfAborted();
  const ghLogs =
    program === 'gh' &&
    args[0] === 'run' &&
    args[1] === 'view' &&
    args.some((arg) => arg === '--log' || arg === '--log-failed');
  if (program === 'git') args = ['-c', `safe.directory=${root.host}`, ...args];
  const settings = {
    ...gitEnvironment,
    ...(program === 'gh' && ghEnvironment),
    ...(program === 'git' && {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: root.remote || process.platform !== 'win32' ? '/dev/null' : 'NUL',
    }),
    GIT_CEILING_DIRECTORIES: (root.remote ? posix.dirname : dirname)(root.host),
  };
  if (root.remote) {
    const chunks: Buffer[] = [];
    let bytes = 0;
    const invocation = [program, ...args].map(shellQuote).join(' ');
    const command = ghLogs
      ? `XDG_CACHE_HOME=$(/usr/bin/mktemp -d /tmp/delion-gh.XXXXXXXXXX) && export XDG_CACHE_HOME && trap '/bin/rm -rf -- "$XDG_CACHE_HOME"' EXIT && command -p ${invocation}`
      : `command -p ${invocation}`;
    const result = await helperSession(root.remote).exec(command, {
      cwd: root.host,
      signal,
      timeoutMs: 20_000,
      env: { ...settings, BASH_ENV: '' },
      onData(chunk) {
        if (bytes < limit) chunks.push(chunk.subarray(0, limit - bytes));
        bytes += chunk.length;
      },
    });
    const error = result.lost
      ? `SSH transfer lost ${result.lost} bytes of output.`
      : bytes > limit
        ? 'VCS output exceeded the capture limit.'
        : result.state === 'timeout'
          ? 'VCS command timed out.'
          : undefined;
    return {
      exitCode: error ? null : result.code,
      output: Buffer.concat(chunks).toString('utf8'),
      ...(error && { error, output_truncated: true }),
    };
  }
  const windows = process.platform === 'win32';
  const executable = process.env.PATH?.split(delimiter)
    .map((entry) => entry.replace(/^"(.*)"$/, '$1'))
    .filter((entry) => isAbsolute(entry))
    .map((entry) => join(entry, windows ? `${program}.exe` : program))
    .find((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
  if (!executable) return { exitCode: null, output: '', error: `Cannot find ${program}.` };
  const cache = ghLogs ? await mkdtemp(join(tmpdir(), 'delion-gh-')) : undefined;
  try {
    return await new Promise((resolve) => {
      const child = execFile(
        executable,
        args,
        {
          cwd: root.host,
          signal,
          timeout: 20_000,
          maxBuffer: limit,
          windowsHide: true,
          env: {
            ...process.env,
            ...settings,
            ...(cache && { XDG_CACHE_HOME: cache }),
            NoDefaultCurrentDirectoryInExePath: '1',
          },
        },
        (error, stdout, stderr) =>
          resolve({
            exitCode: error ? (typeof error.code === 'number' ? error.code : null) : 0,
            output: stdout + stderr,
            ...(error &&
              typeof error.code !== 'number' && {
                error:
                  error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                    ? 'VCS output exceeded the capture limit.'
                    : `${program} could not complete the read.`,
                output_truncated: true,
              }),
          }),
      );
      child.stdin?.on('error', () => {});
      child.stdin?.end();
    });
  } finally {
    if (cache) await rm(cache, { recursive: true, force: true });
  }
}

async function runVcsRead(
  read: NonNullable<ReturnType<typeof vcsReadCommand>>,
  root: ScopedDirectory,
  signal: AbortSignal,
) {
  const { program, args, filters } = read;
  const config = program === 'git' ? [...gitConfig] : [];
  if (filters) {
    const result = await runVcsProgram(
      'git',
      ['--no-pager', 'config', '--null', '--name-only', '--get-regexp', '^filter\\.'],
      root,
      signal,
      128 * 1024,
    );
    const keys = result.output.split('\0').filter(Boolean);
    if (
      (result.exitCode !== 0 && !(result.exitCode === 1 && !keys.length)) ||
      (keys.length && !result.output.endsWith('\0')) ||
      keys.some((key) => !/^filter\.[\w.-]+\.(?:[\w-]+)$/.test(key))
    )
      return {
        exitCode: null,
        output: '',
        error: 'Unable to verify the Git filter configuration.',
      };
    for (const filter of new Set(keys.map((key) => key.slice(0, key.lastIndexOf('.'))))) {
      for (const key of ['clean', 'smudge', 'process', 'required'])
        config.push('-c', `${filter}.${key}=${key === 'required' ? 'false' : ''}`);
    }
  }
  return runVcsProgram(program, [...config, ...args], root, signal);
}

export async function runVcsReads(
  reads: NonNullable<ReturnType<typeof vcsReadCommands>>,
  root: ScopedDirectory,
  signal: AbortSignal,
): Promise<ScopedCommandResult> {
  const cancellation = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  let output = '';
  for (const read of reads) {
    const result = await runVcsRead(read, root, cancellation);
    output += result.output;
    if (Buffer.byteLength(output) > maxCommandOutputBytes)
      return {
        exitCode: null,
        output,
        error: 'VCS output exceeded the capture limit.',
        output_truncated: true,
      };
    if (result.exitCode !== 0) return { ...result, output };
  }
  return { exitCode: 0, output };
}
