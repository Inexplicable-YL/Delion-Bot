import {
  argument,
  effects,
  operand,
  type Effects,
  type Option,
  type Options,
  type Signature,
} from './effects';
import { inspectFiles } from '../rules/inspect-files';
import { inspectText } from '../rules/inspect-text';
import { changeFiles } from '../rules/change-files';
import { archives } from '../rules/archives';
import { development } from '../rules/development';

const commands: Readonly<Record<string, Signature>> = {
  ...inspectFiles,
  ...inspectText,
  ...changeFiles,
  ...archives,
  ...development,
};

export interface Arguments {
  result: Effects;
  positional: string[];
  flags: Set<string>;
  values: Map<string, string[]>;
}

export function parseOptions(args: readonly string[], options: Options): Arguments {
  const result = effects();
  result.inspected = true;
  const positional: string[] = [];
  const flags = new Set<string>();
  const values = new Map<string, string[]>();
  let optionsEnabled = true;
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    if (!optionsEnabled || token === '-' || !token.startsWith('-')) {
      positional.push(token);
      continue;
    }
    if (token === '--') {
      optionsEnabled = false;
      continue;
    }
    const long = token.startsWith('--') || Object.hasOwn(options, token);
    const split = long ? token.indexOf('=') : -1;
    for (let offset = 1; offset < token.length; offset++) {
      const key = long ? (split === -1 ? token : token.slice(0, split)) : '-' + token[offset];
      const kind = options[key];
      if (!kind) {
        result.inspected = false;
        if (!long && offset === 1 && token.length > 2 && /^[a-zA-Z]+$/.test(token.slice(1)))
          continue;
        break;
      }
      flags.add(key);
      if (kind === 'switch' || kind === 'optional' || flag(result, kind)) {
        if (long) {
          if (split !== -1 && kind !== 'optional') result.inspected = false;
          break;
        }
        if (kind === 'optional') break;
        continue;
      }
      const value = long
        ? split === -1
          ? args[++index]
          : token.slice(split + 1)
        : token.slice(offset + 1) || args[++index];
      if (
        value === undefined ||
        (value.startsWith('-') && value !== '-' && !/^-[0-9]/.test(value) && value === args[index])
      )
        result.inspected = false;
      if (value === undefined) break;
      const list = values.get(key) ?? [];
      list.push(value);
      values.set(key, list);
      argument(result, kind, value);
      break;
    }
  }
  return { result, positional, flags, values };
}

function flag(
  result: Effects,
  kind: Option,
): kind is `!${'access' | 'execute' | 'write' | 'delete' | 'opaque' | 'private' | 'remote' | 'publish'}` {
  switch (kind) {
    case '!access':
      result.consequences.add('access');
      return true;
    case '!execute':
      result.consequences.add('execute');
      return true;
    case '!write':
      result.consequences.add('write');
      return true;
    case '!delete':
      result.consequences.add('delete');
      return true;
    case '!private':
      result.consequences.add('private');
      return true;
    case '!publish':
      result.consequences.add('publish');
      return true;
    case '!remote':
      result.consequences.add('remote');
      return true;
    case '!opaque':
      result.consequences.add('opaque');
      return true;
    default:
      return false;
  }
}

export function utilityEffects(name: string, args: readonly string[]) {
  if (!Object.hasOwn(commands, name)) return;
  const { positionals, options, effect } = commands[name]!;
  const { result, flags, positional, values } = parseOptions(args, options);
  if (effect) result.consequences.add(effect);
  const has = (...keys: string[]) => keys.some((key) => flags.has(key));
  const paths = (values: readonly string[], action: 'read' | 'write' | 'delete') => {
    for (const value of values) operand(result, action, value);
  };
  switch (positionals) {
    case 'none':
      if (positional.length) result.inspected = false;
      break;
    case 'text':
      break;
    case 'numbers':
      if (positional.length > 3) result.inspected = false;
      for (const value of positional) argument(result, 'number', value);
      break;
    case 'read':
    case 'write':
    case 'delete':
      paths(positional, positionals);
      break;
    case 'first':
      if (positional.length > 1) result.inspected = false;
      paths(positional, 'read');
      break;
    case 'pair':
      if (positional[0]) operand(result, 'read', positional[0]);
      if (positional[1]) operand(result, 'write', positional[1]);
      if (positional.length > 2) result.inspected = false;
      break;
    case 'compare':
      if (positional.length !== 2) result.inspected = false;
      paths(positional, 'read');
      break;
    case 'source':
      if (!has('-e', '--expression', '-f', '--file')) positional.shift();
      paths(positional, has('-i', '--in-place') ? 'write' : 'read');
      break;
    case 'filter':
      if (!has('-f', '--from-file')) {
        const expression = positional.shift();
        if (expression !== undefined) argument(result, 'expression', expression);
      }
      paths(positional, 'read');
      break;
    case 'mode':
      if (!has('--reference')) positional.shift();
      paths(positional, 'write');
      break;
    case 'link':
    case 'copy':
    case 'move': {
      const target = has('-t', '--target-directory');
      const onlyDirectories = name === 'install' && has('-d', '--directory');
      if (onlyDirectories) paths(positional, 'write');
      else {
        if (!target && positional.length >= 2) operand(result, 'write', positional.pop()!);
        paths(positional, positionals === 'move' ? 'delete' : 'read');
      }
      break;
    }
    case 'command':
      if (positional[0]) operand(result, 'execute', positional[0]);
      break;
  }
  if (name === 'dd') {
    for (const item of positional) {
      if (item.startsWith('of=')) operand(result, 'write', item.slice(3));
      if (item.startsWith('if=')) operand(result, 'read', item.slice(3));
    }
  }
  if (name === 'tar') {
    const extract = has('-x', '--extract', '--get');
    const create = has(
      '-c',
      '--create',
      '-r',
      '--append',
      '-u',
      '--update',
      '-A',
      '--concatenate',
      '--delete',
    );
    if (extract) result.consequences.add('opaque');
    if (create || extract) result.consequences.add('write');
    for (const key of ['-f', '--file']) {
      for (const path of values.get(key) ?? []) operand(result, create ? 'write' : 'read', path);
    }
    if (!create && !extract && !has('-t', '--list')) result.inspected = false;
  }
  if (name === 'rsync' && positional.some((value) => /^[^/]+:/.test(value)))
    result.consequences.add('remote');
  if (name === 'zip' && positional[0]) operand(result, 'write', positional[0]);
  if ((name === 'unzip' || name === '7z') && !has('-l', '-Z', '-t', '-p', '-v'))
    result.consequences.add('write');
  if (name === 'xxd' && has('-r', '-revert')) result.consequences.add('write');
  if (name === 'diff' && has('-r', '--recursive')) result.consequences.add('opaque');
  if (name === 'sort' && has('-o', '--output') && !positional.length) result.inspected = false;
  if (name === 'jq' && !result.inspected) result.consequences.add('opaque');
  result.inspected &&= !effect && !result.consequences.size;
  return result;
}
