import { literalPipelines, type Shell } from '../sandbox/command-names';
import type { SessionPolicy } from '../sandbox/mode';
import { pathCapability, permissionPathApi } from './paths';
import { verifiedRead } from './shell/inspection';
import { cmdEffects } from './operands/cmd';
import { powershellEffects } from './operands/powershell';
import { utilityEffects } from './operands/utility';
import { effects, operand } from './operands/effects';

const rootPattern =
  /^(?:(?:[a-z]:)?[\\/]+|~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$env:USERPROFILE|\.)[\\/]*(?:\*|\*\.\*)?$/i;

export function deletesRoot(target: string, policy: SessionPolicy) {
  const name = target.replace(/^Microsoft\.PowerShell\.Core\\FileSystem::|^FileSystem::/i, '');
  if (rootPattern.test(name)) return true;
  if (name.startsWith('-')) return false;
  const path = name.replace(/[\\/](?:\*|\*\.\*)$/, '');
  return pathCapability({ path, action: 'delete' }, policy).root;
}

export function commandEffects(program: string, args: string[], shell: Shell) {
  const name = program.toLowerCase().replace(/\.(?:cmd|bat)$/, '');
  if (shell === 'powershell') {
    const effect = powershellEffects(name, args);
    if (effect) return effect;
  }
  if (shell !== 'bash') {
    const effect = cmdEffects(name, args);
    if (effect) return effect;
  }
  if (name === 'tar' && args[0] && /^[czxtrjfvu]+$/.test(args[0])) {
    return utilityEffects(name, ['-' + args[0], ...args.slice(1)]);
  }
  return utilityEffects(name, args);
}

export function inspectFromDirectory(command: string, shell: Shell, policy: SessionPolicy) {
  if (shell === 'powershell' || !/^(?:cd|chdir)\s/i.test(command)) return false;
  const pipelines = literalPipelines(command, shell);
  if (!pipelines || pipelines.length < 2) return false;
  let current = policy;
  let reads = 0;
  for (const pipeline of pipelines) {
    const [program, ...args] = pipeline[0]!;
    if (program === 'cd' || (shell === 'cmd' && /^(?:cd|chdir)$/i.test(program ?? ''))) {
      if (pipeline.length !== 1) return false;
      if (shell === 'cmd' && args[0]?.toLowerCase() === '/d') args.shift();
      if (shell === 'bash' && args[0] === '--') args.shift();
      const path = args[0];
      if (args.length !== 1 || !path || path.startsWith('-') || /[%!]/.test(path)) return false;
      const target = pathCapability({ path, action: 'read' }, current);
      if (target.risk || !target.absolute) return false;
      current = { ...policy, cwd: target.absolute };
    } else {
      if (!pipeline.every((tokens) => verifiedRead(tokens, shell, current))) return false;
      reads++;
    }
  }
  return reads > 0;
}

export function windowsRedirections(source: string, shell: 'powershell' | 'cmd') {
  const result = effects();
  const escape = shell === 'cmd' ? '^' : '`';
  let quote: string | undefined;
  for (let index = 0; index < source.length; index++) {
    const char = source[index]!;
    if (char === escape && !quote) {
      index++;
      continue;
    }
    if (quote) {
      if (char === quote) quote = undefined;
      else if (char === escape && shell === 'powershell' && quote === '"') index++;
      continue;
    }
    if (char === '"' || (shell === 'powershell' && char === "'")) {
      quote = char;
      continue;
    }
    if (char !== '<' && char !== '>') continue;
    if (source[index + 1] === '&' && /\d/.test(source[index + 2] ?? '')) {
      index += 2;
      continue;
    }
    if (char === '>' && source[index + 1] === '>') index++;
    while (/\s/.test(source[index + 1] ?? '')) index++;
    let value = '';
    for (; index + 1 < source.length;) {
      const next = source[index + 1]!;
      if (!quote && /[\s|<>;&]/.test(next)) break;
      index++;
      if (next === escape && (!quote || (quote === '"' && shell === 'powershell'))) {
        value += source[++index] ?? '';
        continue;
      }
      if (quote) {
        if (next === quote) quote = undefined;
        else value += next;
      } else if (next === '"' || (shell === 'powershell' && next === "'")) quote = next;
      else value += next;
    }
    if (!value || quote) result.consequences.add('opaque');
    if (value.toLowerCase() !== 'nul' && value.toLowerCase() !== '$null')
      operand(result, char === '>' ? 'write' : 'read', value);
  }
  return result;
}

export function certainOutside(policy: SessionPolicy, shell: Shell, path: string) {
  const api = permissionPathApi(policy);
  if (shell === 'bash' && api.sep === '\\' && /^\/(?![a-z]\/)/i.test(path)) return false;
  if (shell !== 'bash' && api.sep === '/' && /^[a-z]:/i.test(path)) return false;
  return !/[\x60$%!*?~{}[\]<>|\r\n]/.test(path);
}
