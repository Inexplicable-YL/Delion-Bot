import { splitCommand } from './shell/bash-split';
import { commandSegments, type Shell } from '../sandbox/command-names';
import { repositoryEffect } from './shell/repository';
import { commandNetworkRisk } from './network';
import { inlineEffect } from './shell/inline';
import {
  getShellPermissionCheckSurface,
  checkDangerousPatterns,
  dynamicShellSyntax,
  commandHasShellScriptHeredocBody,
} from './shell/bash-safety-scan';
import { matchHardBlockedBash, matchSecretReadForm } from './shell/dangerous-patterns';
import { extractBashPathIntents, commandChangesDirectory } from './shell/path-intents';
import { unwrapCommandWrappers, unwrapBashCommandWrappers } from './shell/bash-wrapper-unwrap';
import { windowsRedirections, commandEffects } from './boundary';
import { serviceEffects } from './operands/service';
import type { SessionPolicy } from '../sandbox/mode';
import { pathCapability, sensitivePath } from './paths';
import { sensitiveValue } from './credentials';
import { networkTarget } from './network';
import type { PathCapabilityAction } from './shell/path-intents';

const reads = new Set([
  'readFile',
  'readFileSync',
  'createReadStream',
  'readlink',
  'readlinkSync',
  'readTextFile',
  'readTextFileSync',
  'read_text',
  'read_bytes',
  'file_get_contents',
  'readfile',
  'loadFile',
  'openAsBlob',
  'readdir',
  'readdirSync',
  'listdir',
  'scandir',
  'glob',
  'globSync',
  'readlines',
  'stat',
  'statSync',
  'lstat',
  'lstatSync',
  'access',
  'accessSync',
  'exists',
  'existsSync',
  'realpath',
  'realpathSync',
  'opendir',
  'opendirSync',
]);
const writers = new Set([
  'writeFile',
  'writeFileSync',
  'writeTextFile',
  'writeTextFileSync',
  'appendFile',
  'appendFileSync',
  'createWriteStream',
  'mkdir',
  'mkdirSync',
  'mkdtemp',
  'mkdtempSync',
  'makedirs',
  'write_text',
  'write_bytes',
  'file_put_contents',
  'touch',
  'outputFile',
  'outputFileSync',
  'writeJson',
  'writeJsonSync',
  'ensureFile',
  'ensureFileSync',
  'ensureDir',
  'ensureDirSync',
]);
const copy = new Set([
  'copyFile',
  'copyFileSync',
  'copy',
  'copySync',
  'cp',
  'cpSync',
  'copyfile',
  'copy2',
  'copytree',
  'copy_file',
]);
const elevated = new Set([
  'chown',
  'chownSync',
  'chmod',
  'chmodSync',
  'lchmod',
  'lchmodSync',
  'lchown',
  'lchownSync',
  'setuid',
  'setgid',
  'setgroups',
  'setreuid',
  'setregid',
  'setresuid',
  'setresgid',
  'symlink',
  'symlinkSync',
  'hardlink',
  'linkSync',
  'link',
  'chroot',
]);
const removals = new Set([
  'unlink',
  'unlinkSync',
  'rm',
  'rmSync',
  'rmdir',
  'rmdirSync',
  'rmtree',
  'remove',
  'removeSync',
  'removedirs',
  'emptyDir',
  'emptyDirSync',
  'truncate',
  'truncateSync',
  'rimraf',
  'rimrafSync',
  'rename',
  'renameSync',
  'move',
  'moveSync',
]);
const subprocesses = new Set([
  'exec',
  'execSync',
  'execFile',
  'execFileSync',
  'spawn',
  'spawnSync',
  'system',
  'popen',
  'Popen',
  'check_call',
  'check_output',
  'fork',
  'eval',
  'execve',
  'execvp',
  'execv',
]);
const calls = new Set([
  ...reads,
  ...writers,
  ...copy,
  ...elevated,
  ...removals,
  ...subprocesses,
  'open',
  'openSync',
  'fopen',
  'Path',
  'fetch',
  'urlopen',
  'post',
  'put',
  'patch',
  'send',
  'sendmail',
  'sendall',
  'connect',
  'request',
  'getenv',
  'require',
  'exists',
  'stat',
  'lstat',
  'access',
  'realpath',
  'opendir',
  'import',
]);

interface Value {
  text: string;
  end: number;
  dynamic: boolean;
}

export function stringValue(source: string, start: number): Value | undefined {
  const quote = source[start];
  if (quote !== "'" && quote !== '"' && quote !== '`') return;
  let text = '';
  let dynamic = false;
  for (let at = start + 1; at < source.length; at++) {
    const char = source[at]!;
    if (char === quote) return { text, end: at + 1, dynamic };
    if (char === '\\') {
      const escaped = source[++at];
      if (!escaped) return;
      if (escaped !== quote && escaped !== '\\' && escaped !== '/') dynamic = true;
      text += escaped;
      continue;
    }
    if (char === '$' && quote === '`' && source[at + 1] === '{') dynamic = true;
    if (char === '\n' && quote !== '`') return;
    text += char;
  }
}

export function whitespace(source: string, start: number) {
  while (start < source.length && /\s/.test(source[start]!)) start++;
  return start;
}

export function literal(
  source: string,
  start: number,
  bindings: ReadonlyMap<string, string>,
  depth = 0,
): Value | undefined {
  if (depth > 4) return;
  const offset = whitespace(source, start);
  const quoted = stringValue(source, offset);
  if (quoted) return quoted;
  const identifier = /[A-Za-z_$][\w$]*/y;
  identifier.lastIndex = offset;
  const match = identifier.exec(source);
  if (!match) return;
  const name = match[0];
  const end = offset + name.length;
  const value = bindings.get(name);
  if (value !== undefined) return { text: value, end, dynamic: false };
  const build = /(?:(?:path|os\.path|posix|win32)\.)?(?:resolve|join|Path)\s*\(/y;
  build.lastIndex = offset;
  if (!build.test(source)) return;
  let cursor = build.lastIndex;
  let path = '';
  while (cursor < source.length) {
    const next = literal(source, cursor, bindings, depth + 1);
    if (!next || next.dynamic) return;
    path = path && !/^(?:[a-z]:)?[\\/]/i.test(next.text) ? path + '/' + next.text : next.text;
    cursor = whitespace(source, next.end);
    if (source[cursor] === ')') return { text: path, end: cursor + 1, dynamic: false };
    if (source[cursor] !== ',') return;
    cursor++;
  }
}

export function firstArguments(
  source: string,
  offset: number,
  bindings: ReadonlyMap<string, string>,
) {
  const values: string[] = [];
  for (let i = 0; i < 2; i++) {
    const value = literal(source, offset, bindings);
    if (!value || value.dynamic) break;
    const end = whitespace(source, value.end);
    if (source[end] !== ',' && source[end] !== ')') break;
    values.push(value.text);
    if (source[end] === ')') break;
    offset = end + 1;
  }
  return values;
}

const dangerousChild =
  /^(?:sudo|su|runas|ssh|scp|sftp|curl|wget|rm|del|rmdir|sh|bash|zsh|cmd|cmd\.exe|powershell|pwsh|eval|docker|kubectl|terraform|git\s+(?:push|reset|clean)|(?:npm|yarn|pnpm)\s+publish)(?:\s|$)/i;
const secretVariable =
  /(?:api[_-]?key|private[_-]?key|password|secret|token|authorization|credentials|passphrase|cookie)/i;
const accessEnvironment =
  /\b(?:process\.env|os\.environ|Deno\.env)\s*(?:\.\s*([\w$]+)|\[\s*['"]([^'"\n]+)['"])/g;

export function scriptRisk(source: string, policy: SessionPolicy, filename: string) {
  const references = new Set<string>();
  const bindings = new Map<string, string>();
  const python = /\.pyw?$/i.test(filename);
  const checkPath = (path: string | undefined, action: PathCapabilityAction) => {
    if (!path) return false;
    if (sensitivePath(path)) return true;
    const capability = pathCapability({ path, action }, policy);
    return Boolean(capability.risk);
  };
  if (
    /\b(?:Object\.(?:keys|values|entries)\s*\(\s*process\.env|process\.env\s*(?:\)|;|,|$)|os\.environ\s*(?:\)|;|,|$)|Deno\.env\.(?:toObject|toJSON)|os\.environ\.items\s*\()/i.test(
      source,
    )
  )
    return 'private';
  for (const match of source.matchAll(accessEnvironment)) {
    if (secretVariable.test(match[1] ?? match[2] ?? '')) return 'private';
  }
  const identifier = /[A-Za-z_$][\w$]*/y;
  for (let offset = 0; offset < source.length;) {
    const char = source[offset]!;
    if ((python && char === '#') || (!python && source.startsWith('//', offset))) {
      const end = source.indexOf('\n', offset);
      if (end === -1) break;
      offset = end + 1;
      continue;
    }
    if (!python && source.startsWith('/*', offset)) {
      const end = source.indexOf('*/', offset + 2);
      if (end === -1) break;
      offset = end + 2;
      continue;
    }
    const string = stringValue(source, offset);
    if (string) {
      if (sensitiveValue(string.text)) return 'private';
      offset = string.end;
      continue;
    }
    identifier.lastIndex = offset;
    const token = identifier.exec(source);
    if (!token) {
      offset++;
      continue;
    }
    const name = token[0];
    offset = identifier.lastIndex;
    const next = whitespace(source, offset);
    if (source[next] === '=' && source[next + 1] !== '=') {
      const value = literal(source, next + 1, bindings);
      if (
        value &&
        !value.dynamic &&
        /^(?:[ \t]*(?:[;,\r\n]|$))/.test(source.slice(value.end, value.end + 80))
      )
        bindings.set(name, value.text);
      else bindings.delete(name);
      continue;
    }
    if ((name === 'from' || name === 'import') && !python) {
      const module = stringValue(source, next);
      if (module?.text.startsWith('.')) references.add(module.text);
    }
    if (!calls.has(name) || source[next] !== '(') continue;
    const [first, second] = firstArguments(source, next + 1, bindings);
    if (removals.has(name)) return 'delete';
    if (elevated.has(name)) return 'access';
    if (name === 'getenv' && first && secretVariable.test(first)) return 'private';
    if (name === 'require' || name === 'import') {
      if (first?.startsWith('.')) references.add(first);
      else if (!first || /^[a-z]:|^\//i.test(first) || sensitivePath(first)) return 'execute';
      continue;
    }
    if (subprocesses.has(name)) {
      if (
        name === 'eval' ||
        (first && (dangerousChild.test(first) || sensitiveValue(first) || /[|;&`]/.test(first)))
      )
        return 'execute';
      continue;
    }
    if (name === 'open' || name === 'openSync' || name === 'fopen') {
      if (checkPath(first, second && /[wax+]/.test(second) ? 'write' : 'read')) return 'private';
    } else if (reads.has(name) || name === 'Path') {
      if (checkPath(first, 'read')) return 'private';
    } else if (writers.has(name)) {
      if (checkPath(first, 'write')) return 'private';
    } else if (copy.has(name)) {
      if (checkPath(first, 'read') || checkPath(second, 'write')) return 'private';
    } else if (first && /^https?:/i.test(first)) {
      const url = URL.parse(first);
      if (!url || networkTarget(url) !== 'public') return 'private';
      if (
        (name !== 'fetch' && name !== 'urlopen') ||
        /\bmethod\s*:\s*['"](?:post|put|patch|delete)/i.test(source.slice(next, next + 512))
      )
        return 'publish';
    }
  }
  return { references };
}

export function scriptShellRisk(source: string, policy: SessionPolicy, filename: string) {
  const shell: Shell = /\.(?:ps1)$/i.test(filename)
    ? 'powershell'
    : /\.(?:cmd|bat)$/i.test(filename)
      ? 'cmd'
      : 'bash';
  if (source.length > 32_000 || source.split(/\r?\n/).length > 128) return 'scope';
  for (const command of source.split(/\r?\n/)) {
    const line = command.trim();
    if (!line || /^(?:#|rem\s|::)/i.test(line)) continue;
    if (/\\[ \t]*$|\^[ \t]*$|`[ \t]*$/.test(line) || /\p{Cf}/u.test(line)) return 'scope';
    const parts = shell === 'bash' ? [line, ...splitCommand(line)] : [line];
    if (parts.length > 12) return 'scope';
    const redirection = shell === 'bash' ? undefined : windowsRedirections(line, shell);
    if (redirection?.consequences.has('opaque')) return 'scope';
    for (const part of parts) {
      const surface = shell === 'bash' ? getShellPermissionCheckSurface(part) : part;
      if (matchSecretReadForm(surface) || sensitiveValue(surface)) return 'private';
      if (commandHasShellScriptHeredocBody(part) || dynamicShellSyntax(surface)) return 'execute';
      const blocked = matchHardBlockedBash(surface);
      if (blocked?.blocked) return 'delete';
      if (checkDangerousPatterns(surface)) return 'scope';
      const candidates = new Set(unwrapCommandWrappers(part));
      if (shell === 'bash')
        for (const inner of unwrapBashCommandWrappers(part)) candidates.add(inner);
      for (const candidate of candidates) {
        const [head, ...args] = commandSegments(candidate, shell)[0] ?? [];
        if (!head) return 'scope';
        const program = head
          .split(/[\\/]/)
          .at(-1)!
          .replace(/\.(?:exe|cmd|bat)$/i, '')
          .toLowerCase();
        const service = serviceEffects(program, args);
        if (service) {
          const { consequences } = service;
          if (consequences.has('private') || consequences.has('access')) return 'private';
          if (consequences.has('publish')) return 'publish';
          if (consequences.has('delete')) return 'delete';
          if (consequences.has('execute')) return 'execute';
          if (!service.inspected) return 'scope';
        }
        const parsed = commandEffects(program, args, shell);
        if (parsed?.consequences.has('private')) return 'private';
        if (parsed?.consequences.has('publish')) return 'publish';
        if (parsed?.consequences.has('access') || parsed?.consequences.has('execute'))
          return 'execute';
        if (parsed?.consequences.has('delete')) return 'delete';
        const paths = [
          ...(service?.paths ?? []),
          ...(parsed?.paths ?? []),
          ...(shell === 'bash' ? extractBashPathIntents(candidate) : []),
          ...(redirection?.paths ?? []),
        ];
        for (const intent of paths) {
          const target = pathCapability(intent, policy);
          if (target.risk === 'sensitive') return 'private';
          if (target.risk === 'ambiguous') return 'scope';
          if (target.risk === 'outside' && (service || intent.action !== 'read')) return 'scope';
        }
        if (inlineEffect(program, args)) return 'execute';
        const network = commandNetworkRisk(program, args);
        if (network === 'credential' || network === 'private' || network === 'upload')
          return 'private';
        if (network === 'remote') return 'execute';
        const repository = repositoryEffect(program, args);
        if (repository === 'credential') return 'private';
        if (repository === 'publish' || repository === 'rewrite' || repository === 'delete')
          return repository === 'delete' ? 'delete' : 'publish';
        if (repository === 'privilege' || repository === 'execute') return 'execute';
        if (commandChangesDirectory(candidate)) return 'scope';
      }
    }
  }
}
