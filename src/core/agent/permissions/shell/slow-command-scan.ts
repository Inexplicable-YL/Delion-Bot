import { shellTokenize } from './shell-tokenize';
import { splitCommand } from './bash-split';
import {
  consumeEnvVarPrefix,
  consumeShellWrapperPrefix,
  unwrapCommandWrappers,
} from './bash-wrapper-unwrap';

const HUGE_POSIX_ROOTS: ReadonlySet<string> = new Set([
  '/',
  '/Users',
  '/home',
  '/System',
  '/Library',
  '/Applications',
  '/usr',
  '/var',
  '/opt',
  '/private',
]);

function normalizeRoot(p: string): string {
  if (p.length > 1 && (p.endsWith('/') || p.endsWith('\\'))) {
    return p.slice(0, -1);
  }
  return p;
}

function isHomeRoot(token: string): boolean {
  const t = normalizeRoot(token);
  if (t === '~' || t === '$HOME' || t === '%USERPROFILE%') return true;

  return /^\$\{(HOME|USERPROFILE)\}$/.test(t);
}

function isWindowsDriveRoot(token: string): boolean {
  return /^[A-Za-z]:[\\/]?$/.test(token);
}

function isHugeRoot(token: string): boolean {
  if (HUGE_POSIX_ROOTS.has(normalizeRoot(token))) return true;
  if (isHomeRoot(token)) return true;
  if (isWindowsDriveRoot(token)) return true;
  return false;
}

function commandBasename(arg0: string): string {
  const slash = Math.max(arg0.lastIndexOf('/'), arg0.lastIndexOf('\\'));
  return slash >= 0 ? arg0.slice(slash + 1) : arg0;
}

function findStartPaths(args: string[]): string[] {
  let i = 0;

  while (i < args.length) {
    const a = args[i] ?? '';
    if (a === '-H' || a === '-L' || a === '-P') {
      i++;
      continue;
    }
    if (a === '-D' || a === '-O') {
      i += a.length === 2 ? 2 : 1;
      continue;
    }
    break;
  }
  const paths: string[] = [];
  for (; i < args.length; i++) {
    const tok = args[i] ?? '';
    if (tok.startsWith('-') || tok === '(' || tok === '!' || tok === ')') break;
    paths.push(tok);
  }
  return paths;
}

function findHasDepthBound(args: string[]): boolean {
  return args.includes('-maxdepth');
}

function rgHasDepthBound(args: string[]): boolean {
  return args.some(
    (a, i) =>
      a === '--max-depth' ||
      a === '--maxdepth' ||
      a.startsWith('--max-depth=') ||
      a.startsWith('--maxdepth=') ||
      ((args[i - 1] === '--max-depth' || args[i - 1] === '--maxdepth') && /^\d+$/.test(a)),
  );
}

function treeHasDepthBound(args: string[]): boolean {
  return args.some(
    (a, i) =>
      a === '-L' ||
      a === '--level' ||
      a.startsWith('--level=') ||
      /^-L\d+$/.test(a) ||
      ((args[i - 1] === '-L' || args[i - 1] === '--level') && /^\d+$/.test(a)),
  );
}

const DELETING_PAYLOAD_RE = /\b(rm|unlink|rmdir|shred)\b/;

function findHasDestructiveAction(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (a === '-delete') return true;
    if (a === '-exec' || a === '-execdir' || a === '-ok' || a === '-okdir') {
      for (let j = i + 1; j < args.length; j++) {
        const tok = args[j] ?? '';
        if (tok === ';' || tok === '\\;' || tok === '+') break;
        if (DELETING_PAYLOAD_RE.test(tok)) return true;
      }
    }
  }
  return false;
}

const GREP_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-e',
  '-f',
  '-m',
  '-A',
  '-B',
  '-C',
  '-d',
  '-D',
  '--regexp',
  '--file',
  '--include',
  '--exclude',
  '--exclude-dir',
  '--include-dir',
  '--max-count',
  '--context',
  '--after-context',
  '--before-context',
]);

function grepPathArgs(args: string[]): string[] {
  let patternSeenViaFlag = false;
  let i = 0;

  for (; i < args.length; i++) {
    const a = args[i] ?? '';
    if (a === '--') {
      i++;
      break;
    }
    if (a.startsWith('-') && a.length > 1) {
      if (a.startsWith('-e') && a.length > 2) patternSeenViaFlag = true;
      else if (a.startsWith('--regexp=') || a.startsWith('--file=')) patternSeenViaFlag = true;
      else if (GREP_VALUE_FLAGS.has(a)) {
        if (a === '-e' || a === '-f' || a === '--regexp' || a === '--file') {
          patternSeenViaFlag = true;
        }
        i++;
      }
      continue;
    }
    break;
  }

  const rest = args.slice(i).filter((t) => !t.startsWith('-'));
  if (patternSeenViaFlag) return rest;
  return rest.slice(1);
}

function inspectSegment(tokens: string[]): boolean {
  if (tokens.length === 0) return false;

  let start = 0;
  for (;;) {
    const afterEnv = consumeEnvVarPrefix(tokens, start);
    const afterWrap = consumeShellWrapperPrefix(tokens, afterEnv);
    if (afterWrap === start) break;
    start = afterWrap;
  }
  const inner = tokens.slice(start);
  if (inner.length === 0) return false;
  const cmd = commandBasename(inner[0] ?? '');
  const args = inner.slice(1);

  if (cmd === 'find') {
    if (findHasDepthBound(args)) return false;

    if (findHasDestructiveAction(args)) return false;
    const startPaths = findStartPaths(args);
    if (startPaths.some(isHugeRoot)) {
      return true;
    }
    return false;
  }

  if (cmd === 'grep' || cmd === 'rg' || cmd === 'egrep' || cmd === 'fgrep') {
    const isRipgrep = cmd === 'rg';
    const recursive =
      isRipgrep ||
      args.some(
        (a) =>
          a === '-r' ||
          a === '-R' ||
          a === '--recursive' ||
          (/^-[a-zA-Z]+$/.test(a) && (a.includes('r') || a.includes('R'))),
      );

    if (isRipgrep && rgHasDepthBound(args)) return false;

    if (recursive && grepPathArgs(args).some(isHugeRoot)) {
      return true;
    }
    return false;
  }

  if (cmd === 'du') {
    if (args.some(isHugeRoot)) {
      return true;
    }
    return false;
  }

  if (cmd === 'ls') {
    const recursive = args.some((a) => a === '-R' || (/^-[a-zA-Z]+$/.test(a) && a.includes('R')));
    if (recursive && args.some(isHugeRoot)) {
      return true;
    }
    return false;
  }

  if (cmd === 'tree') {
    if (treeHasDepthBound(args)) return false;
    if (args.some(isHugeRoot)) {
      return true;
    }
    return false;
  }

  if (cmd.toLowerCase() === 'dir') {
    const recursive = args.some((a) => a.toLowerCase() === '/s');
    if (recursive && args.some(isHugeRoot)) {
      return true;
    }
    return false;
  }

  const lower = cmd.toLowerCase();
  if (lower === 'get-childitem' || lower === 'gci' || lower === 'ls.exe' || lower === 'dir.exe') {
    const recursive = args.some((a) => {
      const al = a.toLowerCase();
      return al === '-recurse' || al === '-r';
    });
    if (recursive && args.some(isHugeRoot)) {
      return true;
    }
    return false;
  }

  return false;
}

export function detectSlowCommand(command: string): boolean {
  for (const candidate of unwrapCommandWrappers(command)) {
    for (const segment of splitCommand(candidate)) {
      const tokens = shellTokenize(segment);
      const hit = inspectSegment(tokens);
      if (hit) return hit;
    }
  }
  return false;
}
