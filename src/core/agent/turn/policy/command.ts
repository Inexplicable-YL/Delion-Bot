import { extractBashPathIntents } from '../../permissions/shell/path-intents';
import { open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { commandSegments, type Shell } from '../../sandbox/command-names';
import { commandEffects, windowsRedirections } from '../../permissions/boundary';
import type { CommandInput } from '../../permissions/command';
import type { SessionPolicy } from '../../sandbox/mode';
function targets(command: string, shell: Shell) {
  const result: string[] = [];
  for (const [program, ...args] of commandSegments(command, shell)) {
    if (!program) continue;
    const info = commandEffects(path.win32.basename(program).replace(/\.exe$/i, ''), args, shell);
    if (info)
      for (const effect of info.paths)
        if (effect.action === 'write' || effect.action === 'delete') result.push(effect.path);
  }
  const intents =
    shell === 'bash'
      ? extractBashPathIntents(command, process.platform === 'win32')
      : windowsRedirections(command, shell).paths;
  for (const intent of intents)
    if (intent.action === 'write' || intent.action === 'delete') result.push(intent.path);

  return result;
}
export function checkNativeCommand(
  policy: SessionPolicy,
  input: CommandInput,
  platform: NodeJS.Platform = process.platform,
) {
  if (platform !== 'win32') return;
  const shell = input.shell === 'sh' ? 'bash' : input.shell;
  const affected = targets(input.command, shell);
  const windows = path.win32;
  const protectedDirs = [
    process.env.SystemRoot ?? 'C:\\Windows',
    process.env.ProgramFiles ?? 'C:\\Program Files',
    process.env.ProgramData ?? 'C:\\ProgramData',
  ];
  for (const candidate of affected) {
    const raw = candidate.replace(/^FileSystem::/i, '').replace(/^\/([a-z])\//i, '$1:/');
    const resolved = windows.resolve(policy.cwd, raw);
    if (protectedDirs.some((root) => inside(root, resolved, windows)))
      return {
        denyKind: 'bypass-immune' as const,
        reason: 'This operation writes to a protected system directory.',
      };
    if (/^\\\\|[%$]/.test(raw))
      return { denyKind: 'review' as const, reason: 'The command target requires confirmation.' };
  }
}
function inside(root: string, location: string, api = path) {
  const rel = api.relative(root, location);
  return !rel || (!api.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + api.sep));
}
async function canonical(location: string) {
  let parent = location;
  for (let n = 0; n < 32; n++) {
    try {
      return path.join(await realpath(parent), path.relative(parent, location));
    } catch {
      const next = path.dirname(parent);
      if (next === parent) break;
      parent = next;
    }
  }
  return location;
}
const scriptType = /\.(?:js|mjs|cjs|ts|ps1|py|rb|sh|bash|cmd|bat)$/i;
async function inspectFile(cwd: string, file: string, signal: AbortSignal) {
  if (!scriptType.test(file) || file.includes('\0')) return;
  const resolved = await realpath(path.resolve(cwd, file)).catch(() => undefined);
  if (!resolved || !inside(cwd, resolved)) return;
  const info = await stat(resolved).catch(() => undefined);
  if (!info?.isFile() || info.size > 65536) return;
  const handle = await open(resolved, 'r').catch(() => undefined);
  if (!handle) return;
  try {
    signal.throwIfAborted();
    const data = Buffer.alloc(65537);
    const { bytesRead } = await handle.read(data);
    signal.throwIfAborted();
    if (bytesRead <= 65536) return data.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
}
function scriptWrites(body: string) {
  const paths: string[] = [];
  for (const hit of body.matchAll(
    /\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|createWriteStream|unlink(?:Sync)?|rm(?:Sync)?|mkdir(?:Sync)?|rmdir(?:Sync)?|write_text|write_bytes)\s*\(\s*(['"])([^'"\r\n]{1,4096})\1/g,
  ))
    if (hit[2]) paths.push(hit[2].replaceAll('\\\\', '\\'));
  for (const hit of body.matchAll(/\bopen\s*\(\s*['"]([^'"\r\n]+)['"]\s*,\s*['"][awx+]/g))
    if (hit[1]) paths.push(hit[1]);
  return paths;
}
export async function protectedWrite(
  policy: SessionPolicy,
  source: string,
  roots: string[],
  signal: AbortSignal,
  interpreter: Shell | 'sh' = process.platform === 'win32' ? 'powershell' : 'bash',
) {
  signal.throwIfAborted();
  const shell = interpreter === 'sh' ? 'bash' : interpreter;
  const cwd = await canonical(policy.cwd);
  const protectedDirs = await Promise.all(roots.filter(Boolean).map(canonical));
  if (!protectedDirs.length) return false;
  const owned = await Promise.all(policy.directories.map((dir) => canonical(dir.host)));
  const targetsState = (absolute: string) =>
    protectedDirs.some(
      (root) =>
        inside(root, absolute) &&
        !owned.some((dir) => dir !== root && inside(root, dir) && inside(dir, absolute)),
    );
  const candidates = new Set(targets(source, shell));
  const files = new Set<string>();
  for (const [program, ...args] of commandSegments(source, shell)) {
    if (!program) continue;
    const exe = path.win32.basename(program).replace(/\.exe$/i, '');
    if (scriptType.test(program)) files.add(program);
    if (/^(?:node|bun|deno|python[\d.]*|ruby|pwsh|powershell|sh|bash|cmd)$/i.test(exe))
      for (const arg of args) {
        if (scriptType.test(arg)) files.add(arg);
        for (const dest of scriptWrites(arg)) candidates.add(dest);
      }
  }
  for (const file of Array.from(files).slice(0, 8)) {
    signal.throwIfAborted();
    const body = await inspectFile(cwd, file, signal);
    if (!body) continue;
    if (/\.(?:ps1|cmd|bat|sh|bash)$/i.test(file)) {
      const type = /\.ps1$/i.test(file)
        ? 'powershell'
        : /\.(cmd|bat)$/i.test(file)
          ? 'cmd'
          : 'bash';
      for (const dest of targets(body, type)) candidates.add(dest);
    } else for (const dest of scriptWrites(body)) candidates.add(dest);
  }
  for (const target of candidates) {
    signal.throwIfAborted();
    const absolute = path.resolve(cwd, target);
    if (targetsState(absolute)) return true;
    const actual = await canonical(absolute);
    if (targetsState(actual)) return true;
  }
  return false;
}
