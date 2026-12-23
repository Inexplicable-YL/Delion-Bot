import { delivery } from '../rules/delivery';
import { collaboration } from '../rules/collaboration';
import { serviceOptions } from '../rules/services';
import { effects, operand } from './effects';

export type ServiceAction =
  'inspect' | 'private' | 'access' | 'write' | 'delete' | 'execute' | 'publish' | 'remote';
export interface Operations extends Readonly<Record<string, ServiceAction | Operations>> {}
export type ServiceOption =
  | 'switch'
  | 'value'
  | 'read'
  | 'write'
  | 'config'
  | 'credential'
  | 'private'
  | 'sensitive'
  | 'endpoint'
  | 'open'
  | 'access';

const services: Operations = { ...delivery, ...collaboration, pip3: collaboration.pip! };
const packageTools = new Set([
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'cargo',
  'pip',
  'pip3',
  'uv',
  'poetry',
  'composer',
  'bundle',
  'gem',
  'dotnet',
]);

export function serviceEffects(program: string, args: readonly string[]) {
  const name = program.toLowerCase().replace(/\.(?:cmd|bat|exe)$/, '');
  if (!Object.hasOwn(services, name)) return;
  const result = effects();
  const flags = serviceOptions[name];
  const packages = packageTools.has(name);
  let operation = services[name];
  let unknown = false;
  let positional = 0;
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    if (token === '--') {
      if (!packages && index + 1 < args.length) unknown = true;
      break;
    }
    if (!token.startsWith('-')) {
      const word = token.toLowerCase();
      if (typeof operation !== 'string') {
        if (operation && Object.hasOwn(operation, word)) operation = operation[word];
        else if (positional === 0 && !packages && (word === 'version' || word === 'help'))
          operation = 'inspect';
        else operation = undefined;
      }
      positional++;
      continue;
    }
    if (args.length === 1 && (token === '--version' || token === '--help')) {
      operation = 'inspect';
      continue;
    }
    const equals = token.indexOf('=');
    let key = equals === -1 ? token : token.slice(0, equals);
    let value = equals === -1 ? undefined : token.slice(equals + 1);
    if (flags && !Object.hasOwn(flags, key) && !token.startsWith('--') && token.length > 2) {
      const short = token.slice(0, 2);
      if (flags[short] && !['switch', 'access', 'sensitive', 'open'].includes(flags[short])) {
        key = short;
        value = token.slice(2).replace(/^=/, '');
      }
    }
    const kind = flags?.[key];
    if (!kind) {
      unknown = true;
      continue;
    }
    if (kind === 'switch') continue;
    if (kind === 'sensitive' || kind === 'access' || kind === 'open') {
      result.consequences.add(
        kind === 'sensitive' ? 'private' : kind === 'open' ? 'execute' : 'access',
      );
      continue;
    }
    if (value === undefined) value = args[++index];
    if (!value || (value.startsWith('-') && value !== '-')) {
      unknown = true;
      continue;
    }
    if (kind === 'value') {
      if (
        name === 'kubectl' &&
        (key === '-o' || key === '--output') &&
        /^(?:go-template-file|templatefile|jsonpath-file)=/.test(value)
      )
        operand(result, 'read', value.slice(value.indexOf('=') + 1));
      continue;
    }
    if (kind === 'private' || kind === 'credential') result.consequences.add('private');
    if (kind === 'endpoint') result.consequences.add('remote');
    if (kind === 'config') result.consequences.add('execute');
    if (kind === 'write' || kind === 'read' || kind === 'config' || kind === 'credential') {
      if (key === '--from-file' && value.includes('=')) value = value.slice(value.indexOf('=') + 1);
      if (value === '-' || value.includes('://')) result.consequences.add('opaque');
      else operand(result, kind === 'write' ? 'write' : 'read', value);
    }
  }
  if (typeof operation !== 'string') {
    if (packages && !result.paths.length && !result.consequences.size) return;
    if (!packages) result.consequences.add('private');
  } else if (operation !== 'inspect')
    result.consequences.add(operation === 'remote' ? 'execute' : operation);
  if (unknown && operation === 'inspect') result.consequences.add('opaque');
  result.inspected = operation === 'inspect' && !result.consequences.size;
  return result;
}
