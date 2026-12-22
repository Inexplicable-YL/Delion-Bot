import type { Shell } from '../../sandbox/command-names';
import type { PathCapabilityIntent } from './path-intents';
import { readCopyMoveOperands } from './powershell-copy-move';
import { parseWindowsNativeDelete } from './windows-native-delete';

const contentWriters = new Set([
  'add-content',
  'ac',
  'set-content',
  'sc',
  'out-file',
  'new-item',
  'ni',
  'set-item',
  'set-itemproperty',
  'new-itemproperty',
  'export-csv',
  'export-clixml',
  'export-alias',
  'tee-object',
  'tee',
  'mkdir',
  'md',
]);

const removals = new Set([
  'del',
  'erase',
  'rd',
  'rmdir',
  'rm',
  'ri',
  'remove-item',
  'remove-itemproperty',
  'clear-content',
  'clear-item',
  'clear-itemproperty',
  'clc',
  'cli',
]);

const permissionChanges = new Set([
  'icacls',
  'cacls',
  'takeown',
  'set-acl',
  'set-executionpolicy',
  'set-mppreference',
  'add-mppreference',
  'remove-mppreference',
  'netsh',
  'new-netfirewallrule',
  'set-netfirewallrule',
  'remove-netfirewallrule',
  'set-netfirewallprofile',
  'set-service',
  'new-service',
  'remove-service',
  'register-scheduledtask',
  'unregister-scheduledtask',
  'set-scheduledtask',
  'schtasks',
  'bcdedit',
  'regedit',
  'runas',
]);

const processChanges = new Set([
  'exit-pssession',
  'enter-pssession',
  'invoke-command',
  'invoke-expression',
  'iex',
  'invoke-item',
  'ii',
  'start-process',
  'start-job',
  'start',
  'stop-process',
  'kill',
  'taskkill',
  'stop-service',
  'start-service',
  'restart-service',
  'stop-computer',
  'restart-computer',
  'shutdown',
]);

const pathOptions = new Set([
  '-path',
  '-literalpath',
  '-lp',
  '-pspath',
  '-filepath',
  '-outfile',
  '-destination',
  '-destinationpath',
]);

const valueOptions = new Set([
  '-value',
  '-encoding',
  '-itemtype',
  '-erroraction',
  '-ea',
  '-filter',
  '-exclude',
  '-include',
  '-newname',
  '-inputobject',
  '-stream',
]);

function outputPaths(args: readonly string[], namedOnly: boolean) {
  const named: string[] = [];
  const positional: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    if (!token.startsWith('-')) {
      positional.push(token);
      continue;
    }
    const colon = token.indexOf(':');
    const option = (colon < 0 ? token : token.slice(0, colon)).toLowerCase();
    const path = pathOptions.has(option);
    if (!path && !valueOptions.has(option)) continue;
    const value = colon < 0 ? args[++index] : token.slice(colon + 1);
    if (path && value) named.push(value);
  }
  return named.length || namedOnly ? named : positional.slice(0, 1);
}

export function nativeEffects(
  command: string,
  shell: Exclude<Shell, 'bash'>,
  program: string,
  args: string[],
) {
  const name = program.toLowerCase();
  const paths: PathCapabilityIntent[] = [];
  if (removals.has(name)) {
    const native = parseWindowsNativeDelete(command, shell);
    const targets = native?.targets ?? args.filter((arg) => !arg.startsWith('-'));
    for (const path of targets) paths.push({ path, action: 'delete' });
    return { paths, effect: 'delete' } as const;
  }
  if (permissionChanges.has(name)) return { paths, effect: 'privilege' } as const;
  if (processChanges.has(name)) return { paths, effect: 'system' } as const;
  if (name === 'reg' && !['query', 'compare'].includes(args[0]?.toLowerCase() ?? ''))
    return { paths, effect: 'privilege' } as const;
  if (shell === 'cmd') {
    if (['copy', 'xcopy', 'move', 'ren', 'rename', 'robocopy'].includes(name)) {
      const operands = args.filter((arg) => !arg.startsWith('/'));
      const remove =
        ['move', 'ren', 'rename'].includes(name) ||
        args.some((arg) => /^\/(?:mov|move|mir|purge)$/i.test(arg));
      if (operands[0]) paths.push({ path: operands[0], action: remove ? 'delete' : 'read' });
      if (operands[1]) paths.push({ path: operands[1], action: 'write' });
      return { paths, effect: remove ? 'delete' : 'write' } as const;
    }
    if (['md', 'mkdir'].includes(name)) {
      for (const path of args) paths.push({ path, action: 'write' });
      return { paths, effect: 'write' } as const;
    }
    return;
  }
  const operands = readCopyMoveOperands(command);
  if (operands) {
    for (const path of operands.sources)
      paths.push({ path, action: operands.move ? 'delete' : 'read' });
    paths.push({ path: operands.destination, action: 'write' });
    return { paths, effect: operands.move ? 'delete' : 'write' } as const;
  }
  if (['move-item', 'mi', 'move', 'mv', 'rename-item', 'ren', 'rni'].includes(name))
    return { paths, effect: 'delete' } as const;
  if (['copy-item', 'cpi', 'copy', 'cp'].includes(name)) return { paths, effect: 'write' } as const;
  if (contentWriters.has(name)) {
    for (const path of outputPaths(args, false)) paths.push({ path, action: 'write' });
    if (paths.some(({ path }) => /^(?:env:|hklm:|hkcu:|registry:|cert:)/i.test(path)))
      return { paths, effect: 'privilege' } as const;
    return { paths, effect: 'write' } as const;
  }
  if (
    [
      'invoke-webrequest',
      'invoke-restmethod',
      'iwr',
      'irm',
      'expand-archive',
      'compress-archive',
    ].includes(name)
  ) {
    for (const path of outputPaths(args, true)) paths.push({ path, action: 'write' });
    if (paths.length || name.endsWith('-archive')) return { paths, effect: 'write' } as const;
  }
}
