import { pathRisk, sensitivePath } from '../paths';
import type { Shell } from '../../sandbox/command-names';
import type { SessionPolicy } from '../../sandbox/mode';
import { isInspectionCandidate } from './safe-command';

const versionQueries = new Set([
  'node',
  'nodejs',
  'deno',
  'bun',
  'python',
  'python3',
  'ruby',
  'go',
  'rustc',
  'cargo',
  'java',
  'javac',
  'dotnet',
  'tsc',
  'cmake',
  'make',
  'bash',
  'sh',
  'git',
  'rg',
]);
const searchSwitches = new Set([
  '--files-with-matches',
  '--files-without-match',
  '--line-number',
  '--no-line-number',
  '--fixed-strings',
  '--ignore-case',
  '--case-sensitive',
  '--smart-case',
  '--word-regexp',
  '--line-regexp',
  '--count',
  '--count-matches',
  '--no-heading',
  '--heading',
  '--no-filename',
  '--with-filename',
  '--only-matching',
  '--no-messages',
  '--quiet',
  '--recursive',
  '--invert-match',
  '--stats',
  '--json',
  '--multiline',
  '--multiline-dotall',
  '--pcre2',
  '--null',
  '--no-config',
  '--no-follow',
  '--no-ignore-vcs',
]);
const numbers = new Set([
  '-A',
  '-B',
  '-C',
  '-m',
  '-M',
  '--before-context',
  '--after-context',
  '--context',
  '--max-count',
  '--max-columns',
  '--max-depth',
  '--maxdepth',
]);
const filters = new Set([
  '-g',
  '--glob',
  '--iglob',
  '--type',
  '-t',
  '--type-not',
  '-T',
  '--exclude',
  '--include',
  '--exclude-dir',
]);
const patterns = new Set(['-e', '--regexp']);
const searchFiles = new Set(['-f', '--file', '--ignore-file']);

function searchPaths(program: string, args: string[]) {
  const paths: string[] = [];
  let pattern = false;
  let options = true;
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    if (options && token === '--') {
      options = false;
      continue;
    }
    if (!options || !token.startsWith('-') || token === '-') {
      if (pattern) paths.push(token);
      else pattern = true;
      continue;
    }
    if (token === '--files' && program === 'rg') {
      pattern = true;
      continue;
    }
    if (searchSwitches.has(token) || /^--color=(?:never|auto|always)$/.test(token)) continue;
    if (
      program === 'rg'
        ? /^-[inIlwFScsvoHNhqPU0]+$/.test(token)
        : /^-[inIlLwFEGcrsvoHhq]+$/.test(token)
    )
      continue;
    if (/^-[ABCm]\d+$/.test(token)) continue;
    const split = token.startsWith('--') ? token.indexOf('=') : -1;
    const flag = split < 0 ? token : token.slice(0, split);
    const value = split < 0 ? args[++index] : token.slice(split + 1);
    if (!value) return;
    if (numbers.has(flag)) {
      if (!/^\d+$/.test(value)) return;
    } else if (filters.has(flag)) {
      if (sensitivePath(value) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value)) return;
    } else if (patterns.has(flag)) pattern = true;
    else if (searchFiles.has(flag)) {
      paths.push(value);
      if (flag !== '--ignore-file') pattern = true;
    } else return;
  }
  return paths;
}

const permissionChecks = new Set([
  '-readable',
  '-writable',
  '-executable',
  '-empty',
  '-print',
  '-print0',
  '-ls',
  '-quit',
  '-prune',
  '-depth',
  '-xdev',
  '-mount',
  '-not',
  '-and',
  '-or',
  '-a',
  '-o',
  '!',
]);
const filenameFilters = new Set(['-name', '-iname', '-path', '-ipath', '-regex', '-iregex']);
const numericFilters = new Set([
  '-maxdepth',
  '-mindepth',
  '-mtime',
  '-mmin',
  '-size',
  '-ctime',
  '-atime',
  '-links',
]);

function findPaths(args: string[]) {
  const paths: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (permissionChecks.has(arg)) continue;
    if (!arg.startsWith('-')) {
      paths.push(arg);
      continue;
    }
    const value = args[++index];
    if (!value) return;
    if (filenameFilters.has(arg)) {
      if (sensitivePath(value)) return;
    } else if (numericFilters.has(arg)) {
      if (!/^[+-]?\d+[bcwkMG]?$/.test(value)) return;
    } else if (arg === '-type') {
      if (!/^[bcdflps]$/.test(value)) return;
    } else if (arg === '-newer') paths.push(value);
    else return;
  }
  return paths;
}

function ordinaryOperands(name: string, args: string[], shell: Shell) {
  if (shell === 'cmd' && name === 'dir') {
    return args.filter((arg) => !/^\/(?:[bdswlnq4x]|[aot](?::?[-a-z]+)?)$/i.test(arg));
  }
  if (name === 'rg' || name === 'grep') return searchPaths(name, args);
  if (name === 'find') return findPaths(args);
  if (name === 'sed') return args.slice(2);
  if (name === 'tail' && args.some((arg) => /^-[^-]*[fF]|^--follow/.test(arg))) return;
  if (name === 'ls' && args.some((arg) => /^-[^-]*[LR]|^--(?:dereference|recursive)/.test(arg)))
    return;
  const paths: string[] = [];
  let options = true;
  for (const arg of args) {
    if (options && arg === '--') options = false;
    else if (options && arg.startsWith('-')) {
      if (/[=\\/]/.test(arg) || sensitivePath(arg)) return;
    } else paths.push(arg);
  }
  return paths;
}

export function verifiedRead(tokens: string[], shell: Shell, policy: SessionPolicy) {
  const [program, ...args] = tokens;
  if (!program || /[\\/]/.test(program)) return false;
  const name = shell === 'bash' ? program : program.toLowerCase().replace(/\.exe$/, '');
  if (name === 'echo') return args.every((arg) => /^[\w .:=-]+$/.test(arg));
  if (
    args.length === 1 &&
    versionQueries.has(name) &&
    args[0] === (name === 'go' ? 'version' : '--version')
  )
    return true;
  if (shell === 'powershell' && name !== 'rg') return false;
  if (
    shell === 'cmd' &&
    !['ls', 'pwd', 'dir', 'type', 'ver', 'where', 'whoami', 'rg'].includes(name)
  )
    return false;
  if ((shell === 'bash' || name === 'rg') && !isInspectionCandidate([name, ...args])) return false;
  const paths = ordinaryOperands(name, args, shell);
  if (!paths || paths.length > 48) return false;
  return paths.every(
    (path) => !/[?*[\]]/.test(path) && !pathRisk({ path, action: 'read' }, policy),
  );
}
