import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { commandSegments } from '../sandbox/command-names';
import type { SessionPolicy } from '../sandbox/mode';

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
const taskDefinitions = new Map([
  ['make', ['GNUmakefile', 'makefile', 'Makefile']],
  ['cmake', ['CMakeLists.txt', 'CMakePresets.json']],
  ['cargo', ['Cargo.toml', 'build.rs']],
  ['go', ['go.mod', 'go.work']],
  ['mvn', ['pom.xml']],
  ['gradle', ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']],
  ['pytest', ['pyproject.toml', 'pytest.ini', 'conftest.py']],
  ['uv', ['pyproject.toml']],
]);

const workspaceSelectors =
  /^(?:-C|-w|-r|--(?:dir|cwd|prefix|workspace|workspaces|workspace-root|filter|recursive|project|file|manifest-path|config))(?:=|$)/;
const dynamicRunners = new Set(['exec', 'dlx', 'x', 'create']);

export type TaskDefinition = { fingerprint: string; scripts: string[] } | 'unresolved';

function readDefinition(cwd: string, name: string) {
  const path = join(cwd, name);
  if (!constants.O_NOFOLLOW) {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return;
    if (!entry.isFile()) return null;
  }
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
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
        if (!program || !verb || !packageTools.has(program)) continue;
        const nested = scriptInvocation.has(verb) ? script : verb;
        if (nested && Object.hasOwn(scripts, nested)) pending.add(nested);
      }
    }
  }
  return [...bodies.values()];
}

export function taskDefinition(
  policy: SessionPolicy,
  words: readonly string[],
): TaskDefinition | undefined {
  const [program, ...args] = words;
  if (!program || policy.directories[0]?.remote) return;
  const name = program.toLowerCase().replace(/\.(?:cmd|exe)$/, '');
  const files = taskDefinitions.get(name);
  if (!files && !packageTools.has(name)) return;
  if (args.some((arg) => workspaceSelectors.test(arg))) return 'unresolved';
  const digest = createHash('sha256');
  try {
    if (files) {
      let found = false;
      for (const file of files) {
        const source = readDefinition(policy.cwd, file);
        if (source === null) return 'unresolved';
        if (source !== undefined) {
          found = true;
          digest.update(JSON.stringify([file, source]));
        }
      }
      return found ? { fingerprint: digest.digest('hex'), scripts: [] } : 'unresolved';
    }
    const verb = args[0];
    if (!verb || verb.startsWith('-')) return;
    if (dynamicRunners.has(verb)) return 'unresolved';
    const task = scriptInvocation.has(verb) ? args[1] : verb;
    if (!task || !/^[\w.:-]+$/.test(task)) return 'unresolved';
    const manifest = readDefinition(policy.cwd, 'package.json');
    if (!manifest) return 'unresolved';
    const bodies = packageScripts(manifest, task);
    if (!bodies)
      return scriptInvocation.has(verb) || localScriptNames.has(task) ? 'unresolved' : undefined;
    digest.update(manifest);
    return { fingerprint: digest.digest('hex'), scripts: bodies };
  } catch {
    return 'unresolved';
  }
}
