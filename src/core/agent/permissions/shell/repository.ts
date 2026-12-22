import { sensitivePath } from '../paths';

const gitOptionsWithValue = new Set([
  '-c',
  '-C',
  '--config-env',
  '--exec-path',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
]);

const unsafeConfiguration =
  /^(?:alias\.|core\.(?:hooksPath|sshCommand|fsmonitor|pager|editor)|credential\.|filter\.|diff\.|remote\..*\.(?:receivepack|uploadpack)|url\.|http\.)/i;
const destructiveGit = new Set([
  'filter-branch',
  'filter-repo',
  'prune',
  'prune-packed',
  'replace',
  'update-ref',
  'symbolic-ref',
  'read-tree',
  'checkout-index',
]);

const localGit = new Set([
  'add',
  'apply',
  'am',
  'bisect',
  'branch',
  'checkout',
  'cherry-pick',
  'clone',
  'commit',
  'config',
  'fetch',
  'init',
  'merge',
  'mv',
  'notes',
  'pull',
  'rebase',
  'revert',
  'reset',
  'restore',
  'sparse-checkout',
  'stash',
  'submodule',
  'switch',
  'tag',
  'worktree',
]);

function gitEffect(args: readonly string[]) {
  let index = 0;
  while (args[index]?.startsWith('-')) {
    const option = args[index++]!;
    if (option === '-c') {
      if (unsafeConfiguration.test(args[index] ?? '')) return 'execute';
      index++;
      continue;
    }
    if (option.startsWith('-c') && unsafeConfiguration.test(option.slice(2))) return 'execute';
    if (option === '--config-env' || option.startsWith('--config-env=')) return 'credential';
    if (option.startsWith('--exec-path')) return 'execute';
    if (gitOptionsWithValue.has(option)) index++;
  }
  const verb = args[index++];
  if (!verb) return;
  const rest = args.slice(index);
  const flags = rest.slice(0, rest.includes('--') ? rest.indexOf('--') : undefined);
  const has = (pattern: RegExp) => flags.some((token) => pattern.test(token));
  if (rest.some(sensitivePath)) return 'credential';
  if (verb === 'credential' || verb.startsWith('credential-')) return 'credential';
  if (has(/^--(?:exec|upload-pack|receive-pack|ext-diff|textconv)(?:=|$)/)) return 'execute';
  if (verb === 'push' || verb === 'send-pack') {
    if (has(/^(?:--dry-run|-n)$/)) return 'network';
    if (has(/^(?:--force(?:-with-lease|-if-includes)?(?:=|$)|--mirror|--delete|-[^-]*[fd]|\+|:)/))
      return 'rewrite';
    return 'publish';
  }
  if (verb === 'rm') return 'delete';
  if (destructiveGit.has(verb)) return 'rewrite';
  if (verb === 'clean') return has(/^(?:--dry-run|-[^-]*n)/) ? 'inspect' : 'delete';
  if (verb === 'reset' && has(/^--(?:hard|merge|keep)$/)) return 'rewrite';
  if (verb === 'restore' && !has(/^(?:--staged|-S)$/)) return 'rewrite';
  if (
    (verb === 'checkout' || verb === 'switch') &&
    (rest.includes('--') || has(/^(?:--force|--discard-changes|-[^-]*f|-B|-C|\.)$/))
  )
    return 'rewrite';
  if (verb === 'stash' && /^(?:drop|clear|pop)$/.test(rest[0] ?? '')) return 'rewrite';
  if (verb === 'worktree' && /^(?:remove|prune)$/.test(rest[0] ?? '')) return 'delete';
  if (verb === 'reflog' && /^(?:delete|expire|drop)$/.test(rest[0] ?? '')) return 'rewrite';
  if ((verb === 'branch' || verb === 'tag') && has(/^(?:--delete|--force|-[^-]*[dDf])/))
    return 'rewrite';
  if (verb === 'commit' && has(/^--amend$/)) return 'rewrite';
  if (verb === 'config') {
    if (rest.some((arg) => unsafeConfiguration.test(arg))) return 'execute';
    if (has(/^--(?:global|system|file|includes)/)) return 'privilege';
  }
  if (verb === 'remote' && /^(?:add|remove|rm|set-url|rename|prune)$/.test(rest[0] ?? ''))
    return 'publish';
  if (localGit.has(verb)) return 'write';
}

const publication = new Set([
  'publish',
  'unpublish',
  'deploy',
  'deprecate',
  'yank',
  'release',
  'transfer',
  'promote',
]);

const registryAccess = new Set([
  'access',
  'login',
  'logout',
  'adduser',
  'owner',
  'token',
  'profile',
  'dist-tag',
  'set',
]);

const packageManagers = new Set([
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'cargo',
  'poetry',
  'uv',
  'pip',
  'pip3',
  'dotnet',
  'gem',
  'composer',
]);

const packageChanges = new Set([
  'add',
  'install',
  'i',
  'ci',
  'upgrade',
  'update',
  'up',
  'link',
  'unlink',
  'init',
  'create',
  'restore',
]);

const scriptRunners = new Set(['exec', 'dlx', 'x', 'run', 'run-script']);

export function repositoryEffect(program: string, args: readonly string[]) {
  const name = program.toLowerCase().replace(/\.(?:cmd|bat)$/, '');
  if (name === 'git') return gitEffect(args);
  if (name === 'gh' || name === 'glab') {
    if (args.includes('auth') || args.includes('secret')) return 'credential';
    if (args.includes('delete') || args.includes('rm')) return 'delete';
    if (
      args.some((arg) =>
        /^(?:comment|post|merge|edit|create|close|reopen|review|approve|upload|trigger|cancel|enable|disable)$/.test(
          arg,
        ),
      )
    )
      return 'publish';
    if (
      args[0] === 'api' &&
      args.some((arg) => /^(?:-X|--method|-[fF]|--field|--raw-field|--input)/.test(arg))
    )
      return 'publish';
    return 'network';
  }
  if (['npx', 'bunx', 'pnpx', 'uvx'].includes(name)) return 'execute';
  if (!packageManagers.has(name)) return;
  const words = args.filter((arg) => !arg.startsWith('-'));
  if (words.some((word) => publication.has(word))) return 'publish';
  if (words.some((word) => registryAccess.has(word))) return 'privilege';
  if (args.some((arg) => /^(?:--global|-g|--system|--prefix|--root)(?:=|$)/.test(arg)))
    return 'privilege';
  if (words.some((word) => ['uninstall', 'remove', 'rm', 'prune', 'clean'].includes(word)))
    return 'delete';
  if (words.some((word) => packageChanges.has(word))) return 'install';
  if (words.some((word) => scriptRunners.has(word))) return 'script';
}
