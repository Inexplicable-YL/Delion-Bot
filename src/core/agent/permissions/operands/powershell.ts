import { aliases, cmdlets, type Cmdlet, type Parameter } from '../rules/powershell';
import { argument, combine, effects, operand, type Effects } from './effects';
import { tokenizeSimplePowerShell } from '../shell/safe-command';
import { sensitivePath } from '../paths';

const unsafeProvider = /^(?:[^:]+::|[a-z_][\w.-]+:|[\\/]{2})/i;
const simpleProperty = /^[a-z_][\w.-]*(?:,[a-z_][\w.-]*)*$/i;
const propertyFlags = new Set(['property', 'expandproperty', 'excludeproperty', 'groupby']);
const noContentGlobs = new Set([
  'get-content',
  'get-filehash',
  'select-string',
  'import-csv',
  'format-hex',
]);
const streamSwitches = new Set(['wait', 'followsymlink', 'paging']);
const blockedSwitches = new Set(['stream', 'online', 'showwindow']);
const linkedItems = new Set(['junction', 'symboliclink', 'hardlink']);
const queryLocations = new Set([
  'get-item',
  'get-childitem',
  'get-location',
  'resolve-path',
  'test-path',
  'get-itemproperty',
  'get-itempropertyvalue',
  'get-acl',
]);

function pathArgument(result: Effects, command: string, kind: Parameter, value: string) {
  if (
    unsafeProvider.test(value) ||
    value.startsWith('@') ||
    value.slice(/^[a-z]:/i.test(value) ? 2 : 0).includes(':')
  ) {
    result.consequences.add('private');
    result.inspected = false;
    return;
  }
  const action = kind === 'literal' ? 'read' : kind;
  if (action !== 'read' && action !== 'write' && action !== 'delete' && action !== 'execute')
    return;
  const wildcard = value.search(/[?*[\]]/);
  if (wildcard !== -1 && kind !== 'literal') {
    const slash = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
    if (
      !queryLocations.has(command) ||
      noContentGlobs.has(command) ||
      wildcard < slash ||
      sensitivePath(value)
    ) {
      result.inspected = false;
      result.consequences.add('opaque');
    } else {
      operand(result, 'read', slash < 0 ? '.' : value.slice(0, slash + 1));
      return;
    }
  }
  operand(result, action, value);
}

function parameter(result: Effects, command: string, key: string, kind: Parameter, value: string) {
  if (!value || /[\r\n]/.test(value)) result.inspected = false;
  switch (kind) {
    case 'literal':
    case 'read':
    case 'write':
    case 'delete':
    case 'execute':
      pathArgument(result, command, kind, value);
      return;
    case 'variable':
      result.consequences.add('opaque');
      return;
    case 'property':
      if (!simpleProperty.test(value)) result.inspected = false;
      if (
        propertyFlags.has(key) &&
        /(?:password|secret|credential|access.?token|private.?key|environment)/i.test(value)
      )
        result.consequences.add('private');
      return;
    case 'wildcard':
      if (/[\\/:]/.test(value) || sensitivePath(value)) result.inspected = false;
      return;
    case 'limit':
      if (!/^\d{1,9}(?:,\d{1,9})*$/.test(value)) result.inspected = false;
      return;
    case 'switch':
      result.inspected = false;
      return;
    default:
      argument(result, kind, value);
  }
}

function bindName(rule: Cmdlet, key: string) {
  if (Object.hasOwn(rule.parameters, key)) return key;
  if (key.length < 2) return;
  const candidates = Object.keys(rule.parameters).filter((name) => name.startsWith(key));
  if (candidates.length === 1) return candidates[0];
}

export function powershellEffects(program: string, args: readonly string[], piped = false) {
  const token = program.toLowerCase();
  const command = Object.hasOwn(aliases, token) ? aliases[token]! : token;
  if (!Object.hasOwn(cmdlets, command)) return;
  const rule = cmdlets[command]!;
  const result = effects();
  switch (rule.usage) {
    case 'source':
      result.inspected = !piped;
      break;
    case 'pipe':
      result.inspected = piped;
      break;
    case 'either':
      result.inspected = true;
      break;
    default:
      result.consequences.add(rule.usage);
  }
  const positional: string[] = [];
  const bound = new Set<string>();
  for (let index = 0; index < args.length; index++) {
    const value = args[index]!;
    const match = /^[-\u2013\u2014\u2015]([a-z][a-z0-9]*)(?::(.*))?$/i.exec(value);
    if (!match) {
      if (value.startsWith('-') || value.startsWith('@')) result.inspected = false;
      positional.push(value);
      continue;
    }
    const requested = match[1]!.toLowerCase();
    const key = bindName(rule, requested);
    if (!key) {
      result.inspected = false;
      continue;
    }
    if (requested !== key || bound.has(key)) result.inspected = false;
    bound.add(key);
    if (key === 'lp' || key === 'literalpath' || key === 'pspath') bound.add('path');
    if (blockedSwitches.has(key) || streamSwitches.has(key)) {
      result.consequences.add(
        key === 'stream'
          ? 'private'
          : key === 'online' || key === 'showwindow'
            ? 'execute'
            : 'opaque',
      );
      continue;
    }
    const kind = rule.parameters[key]!;
    const inline = match[2];
    if (kind === 'switch') {
      if (inline !== undefined) result.inspected = false;
      continue;
    }
    const argumentValue = inline || args[++index];
    if (argumentValue === undefined || argumentValue.startsWith('-')) {
      result.inspected = false;
      if (!inline) index--;
      continue;
    }
    if ((key === 'type' || key === 'itemtype') && linkedItems.has(argumentValue.toLowerCase()))
      result.consequences.add('access');
    parameter(result, command, key, kind, argumentValue);
  }
  const remaining = rule.positional.filter((name) => !bound.has(name));
  for (const [index, value] of positional.entries()) {
    const key = remaining[index];
    if (!key) {
      result.inspected = false;
      if (rule.usage === 'delete') operand(result, 'delete', value);
      continue;
    }
    const kind = rule.parameters[key]!;
    parameter(result, command, key, kind, value);
  }
  if (command === 'get-command' && !bound.has('listimported')) result.inspected = false;
  if (command === 'get-help' || (command === 'get-random' && bound.has('setseed')))
    result.inspected = false;
  if (command === 'get-childitem' && bound.has('recurse') && bound.has('force'))
    result.inspected = false;
  if (noContentGlobs.has(command) && !piped && !result.paths.length) result.inspected = false;
  if (command === 'get-process' && (bound.has('module') || bound.has('fileversioninfo')))
    result.inspected = false;
  result.inspected &&= !result.consequences.size;
  return result;
}

const dotNetRead =
  /^\s*\[(?:System\.)?IO\.File\]::(?:ReadAllText|ReadAllLines|ReadAllBytes|Exists)\(\s*(?:'([^']+)'|"([^"$`]+)")\s*\)\s*$/i;

export function pipelineEffects(command: string) {
  if (command.length > 8192 || /[`$@#;{}\r\n\u2018-\u201f]/.test(command)) return;
  const result = effects();
  result.inspected = true;
  let start = 0;
  let quote: string | undefined;
  let piped = false;
  let count = 0;
  for (let index = 0; index <= command.length; index++) {
    const character = command[index];
    if (quote) {
      if (character === quote) quote = undefined;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character !== undefined && character !== '|') {
      if (character === ',' || character === '&' || character === '<' || character === '>') return;
      continue;
    }
    if (++count > 12) return;
    const segment = command.slice(start, index).trim();
    start = index + 1;
    const dotNet = !piped && dotNetRead.exec(segment);
    if (dotNet) pathArgument(result, 'get-content', 'literal', dotNet[1] ?? dotNet[2]!);
    else {
      if (!/^[\w-]+(?:\s|$)/.test(segment)) return;
      const tokens = tokenizeSimplePowerShell(segment);
      if (!tokens?.length) return;
      const next = powershellEffects(tokens[0]!, tokens.slice(1), piped);
      if (!next) return;
      combine(result, next);
    }
    piped = true;
  }
  if (quote || !count || result.paths.length > 48) return;
  result.inspected &&= !result.consequences.size;
  return result;
}
