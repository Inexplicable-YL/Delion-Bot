import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { commandSegments } from '../sandbox/command-names';
import type { SessionPolicy } from '../sandbox/mode';
import { pathCapability } from './paths';
import { scriptRisk, scriptShellRisk } from './script-risk';

const packageTools = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const scriptInvocation = new Set(['run', 'run-script']);
const localScriptNames = new Set([
  'build',
  'check',
  'lint',
  'test',
  'start',
  'dev',
  'format',
  'typecheck',
  'prepare',
  'preview',
]);
const dynamicRunners = new Set(['exec', 'dlx', 'x', 'create']);
const scriptEngines = new Set([
  'node',
  'nodejs',
  'tsx',
  'ts-node',
  'python',
  'python3',
  'py',
  'bash',
  'sh',
  'pwsh',
  'powershell',
]);
const executableExtensions = new Set([
  '.js',
  '.cjs',
  '.mjs',
  '.ts',
  '.mts',
  '.cts',
  '.jsx',
  '.tsx',
  '.py',
  '.pyw',
  '.sh',
  '.bash',
  '.ps1',
  '.cmd',
  '.bat',
]);
const jsExtensions = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx'];
const configFiles = (name: string) => jsExtensions.map((ext) => name + ext);
const tasks = new Map([
  ['make', ['GNUmakefile', 'makefile', 'Makefile']],
  ['cmake', ['CMakeLists.txt', 'CMakePresets.json', 'CMakeUserPresets.json']],
  ['cargo', ['Cargo.toml', 'build.rs']],
  ['go', ['go.mod', 'go.work']],
  ['mvn', ['pom.xml']],
  [
    'gradle',
    [
      'build.gradle',
      'build.gradle.kts',
      'settings.gradle',
      'settings.gradle.kts',
      'gradle.properties',
    ],
  ],
  ['pytest', ['pyproject.toml', 'pytest.ini', 'conftest.py', 'tox.ini', 'setup.cfg']],
  ['uv', ['pyproject.toml', 'uv.toml']],
  ['ruff', ['pyproject.toml', 'ruff.toml', '.ruff.toml']],
  ['tsc', ['tsconfig.json']],
  ['vitest', [...configFiles('vitest.config'), ...configFiles('vite.config')]],
  ['jest', [...configFiles('jest.config'), 'jest.config.json']],
  [
    'eslint',
    [
      ...configFiles('eslint.config'),
      '.eslintrc',
      '.eslintrc.json',
      '.eslintrc.js',
      '.eslintrc.cjs',
    ],
  ],
  [
    'prettier',
    [
      '.prettierrc',
      '.prettierrc.json',
      '.prettierrc.yml',
      '.prettierrc.yaml',
      '.prettierrc.toml',
      ...configFiles('prettier.config'),
      ...configFiles('.prettierrc'),
    ],
  ],
  ['vite', configFiles('vite.config')],
  ['rollup', configFiles('rollup.config')],
  ['webpack', configFiles('webpack.config')],
]);
const selection =
  /^(?:-C|-w|-r|--(?:dir|cwd|prefix|workspace|workspaces|workspace-root|filter|recursive|project|file|manifest-path|config))(?:=|$)/;
const codeOptions = new Set([
  '--loader',
  '--experimental-loader',
  '--require',
  '-r',
  '--import',
  '--env-file',
  '--env-file-if-exists',
  '-c',
  '-m',
  '-e',
  '-p',
  '--eval',
  '--print',
  '-command',
  '-encodedcommand',
]);
const passThrough = new Set([
  '--no-warnings',
  '--enable-source-maps',
  '--no-deprecation',
  '--experimental-strip-types',
  '--strip-types',
  '--unhandled-rejections=strict',
  '--trace-warnings',
  '-u',
  '-B',
  '-I',
  '-s',
  '-E',
  '-noprofile',
  '-noninteractive',
  '-file',
  '--',
]);

export type TaskDefinition =
  { fingerprint: string; scripts: string[]; affectedFile?: string } | 'unresolved';

function readDefinition(path: string) {
  if (!constants.O_NOFOLLOW) {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return;
    if (!entry.isFile()) return null;
  }
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  try {
    const entry = fstatSync(fd);
    if (!entry.isFile() || entry.size > 512 * 1024) return null;
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function packageScripts(content: string, name: string) {
  const manifest: unknown = JSON.parse(content);
  if (!manifest || typeof manifest !== 'object' || !('scripts' in manifest)) return;
  const scripts = manifest.scripts;
  if (!scripts || typeof scripts !== 'object' || !Object.hasOwn(scripts, name)) return;
  const pending = new Set([name]);
  const bodies = new Map<string, string>();
  for (const task of pending) {
    for (const item of ['pre' + task, task, 'post' + task]) {
      if (!Object.hasOwn(scripts, item) || bodies.has(item)) continue;
      const source: unknown = Reflect.get(scripts, item);
      if (typeof source !== 'string' || source.length > 2000 || bodies.size >= 32) return;
      bodies.set(item, source);
      for (const [program, verb, script] of commandSegments(
        source,
        process.platform === 'win32' ? 'cmd' : 'bash',
      )) {
        if (!program) continue;
        const executable = program.toLowerCase().replace(/\.(?:cmd|exe)$/, '');
        if (executable.startsWith('./') || executable.startsWith('.\\')) pending.add(executable);
        if (!verb || !packageTools.has(program)) continue;
        const nested = scriptInvocation.has(verb) ? script : verb;
        if (nested && Object.hasOwn(scripts, nested)) pending.add(nested);
      }
    }
  }
  return [...bodies.values()];
}

function scriptPath(args: readonly string[]) {
  for (const arg of args) {
    if (!arg.startsWith('-')) return arg;
    const flag = arg.split('=', 1)[0]!.toLowerCase();
    if (codeOptions.has(flag) || (!passThrough.has(arg) && !passThrough.has(flag))) return;
  }
}

function references(filename: string) {
  const extension = extname(filename);
  if (executableExtensions.has(extension) || extension === '.json') return [filename];
  return [
    filename,
    ...jsExtensions.map((ext) => filename + ext),
    ...jsExtensions.map((ext) => join(filename, 'index' + ext)),
  ];
}

function shellLines(source: string) {
  const lines: string[] = [];
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim() || /^\s*(?:#|rem\s|::)/i.test(line)) continue;
    if (line.length > 2000 || lines.length >= 32 || /[\\^`]$/.test(line)) return;
    lines.push(line.trim());
  }
  return lines;
}

function inspectDefinitions(
  policy: SessionPolicy,
  files: readonly string[],
  scripts: string[],
  manifest?: string,
  entry?: string,
): TaskDefinition {
  const digest = createHash('sha256');
  const pending = new Set<string>();
  const seen = new Set<string>();
  const configs = new Set(files);
  const root = resolve(policy.cwd);
  let size = 0;
  let unresolved = false;
  let affectedFile: string | undefined;
  if (manifest) digest.update(JSON.stringify(['package.json', manifest]));
  if (entry) pending.add(entry);
  for (const body of scripts) {
    const commands = commandSegments(body, process.platform === 'win32' ? 'cmd' : 'bash');
    for (const [head, ...args] of commands) {
      if (!head) continue;
      const program = head.toLowerCase().replace(/\.(?:cmd|exe)$/, '');
      if (program.startsWith('./') || program.startsWith('.\\')) pending.add(program);
      if (scriptEngines.has(program)) {
        const file = scriptPath(args);
        if (file) pending.add(file);
        else unresolved = true;
      }
      if (tasks.has(program)) {
        for (const config of tasks.get(program)!) configs.add(config);
        for (const [index, arg] of args.entries()) {
          if (arg.startsWith('--config=')) pending.add(arg.slice(9));
          if (arg === '--config' || (program === 'tsc' && (arg === '-p' || arg === '--project'))) {
            const file = args[index + 1];
            if (file) pending.add(file);
            else unresolved = true;
          }
        }
      }
    }
  }
  const include = (file: string, required: boolean) => {
    const absolute = resolve(root, file);
    const key = relative(root, absolute);
    if (
      !key ||
      key === '..' ||
      key.startsWith('..' + sep) ||
      resolve(root, key) !== absolute ||
      key.includes('\0') ||
      /[:*?\x5b\x5d${}]/.test(key)
    )
      return false;
    if (seen.has(key)) return true;
    if (seen.size >= 40 || size >= 1024 * 1024) return false;
    if (
      (key.includes(sep) || required) &&
      pathCapability({ path: key, action: 'read' }, policy).risk
    )
      return false;
    const source = readDefinition(absolute);
    if (source === undefined) return undefined;
    if (source === null || source.includes('\x00')) return false;
    seen.add(key);
    size += Buffer.byteLength(source);
    digest.update(JSON.stringify([key, source]));
    const extension = extname(key).toLowerCase();
    if (!executableExtensions.has(extension)) return !required || extension === '.json';
    if (/\.(?:sh|bash|ps1|cmd|bat)$/.test(extension)) {
      const risk = scriptShellRisk(source, policy, key);
      if (risk) affectedFile ??= key;
      const lines = shellLines(source);
      if (!lines || lines.length + scripts.length > 48) return false;
      scripts.push(...lines);
    } else {
      const checked = scriptRisk(source, policy, key);
      if (typeof checked === 'string') affectedFile ??= key;
      else
        for (const module of checked.references) {
          if (pending.size >= 40) return false;
          pending.add(join(dirname(key), module));
        }
    }
    return true;
  };
  for (const file of configs) {
    if (include(file, false) === false) unresolved = true;
  }
  for (const file of pending) {
    let resolved = false;
    for (const candidate of references(file)) {
      const result = include(candidate, true);
      if (result === undefined) continue;
      resolved = result;
      break;
    }
    if (!resolved) unresolved = true;
  }
  if (!affectedFile && (unresolved || (!manifest && !seen.size))) return 'unresolved';
  return { scripts, fingerprint: digest.digest('hex'), affectedFile };
}

export function taskDefinition(
  policy: SessionPolicy,
  words: readonly string[],
): TaskDefinition | undefined {
  const [program, ...args] = words;
  if (!program) return;
  const name = program.toLowerCase().replace(/\.(?:cmd|exe)$/, '');
  const files = tasks.get(name);
  const engine = scriptEngines.has(name);
  if (!files && !packageTools.has(name) && !engine) return;
  if (policy.directories[0]?.remote) return 'unresolved';
  try {
    if (engine) {
      const entry = scriptPath(args);
      if (!entry) return 'unresolved';
      return inspectDefinitions(policy, [], [], undefined, entry);
    }
    if (args.some((arg) => selection.test(arg))) return 'unresolved';
    if (files) return inspectDefinitions(policy, files, []);
    const verb = args[0];
    if (!verb || verb.startsWith('-') || dynamicRunners.has(verb)) return 'unresolved';
    const task = scriptInvocation.has(verb) ? args[1] : verb;
    if (!task || !/^[-\w.:]+$/.test(task)) return 'unresolved';
    const manifest = readDefinition(join(policy.cwd, 'package.json'));
    if (!manifest) return 'unresolved';
    const bodies = packageScripts(manifest, task);
    if (!bodies)
      return scriptInvocation.has(verb) || localScriptNames.has(task) ? 'unresolved' : undefined;
    return inspectDefinitions(policy, [], bodies, manifest);
  } catch {
    return 'unresolved';
  }
}
