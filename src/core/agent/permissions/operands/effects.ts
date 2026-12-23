import type { PathCapabilityAction, PathCapabilityIntent } from '../shell/path-intents';

export type Consequence =
  'write' | 'delete' | 'access' | 'execute' | 'private' | 'publish' | 'remote' | 'opaque';

export interface Effects {
  paths: PathCapabilityIntent[];
  consequences: Set<Consequence>;
  inspected: boolean;
}

export function effects(): Effects {
  return { paths: [], consequences: new Set(), inspected: false };
}

export function operand(result: Effects, action: PathCapabilityAction, value: string) {
  if (action !== 'read') result.consequences.add(action);
  if (!value || value === '-') return;
  result.paths.push({ path: value, action });
}

export function combine(result: Effects, next: Effects) {
  result.inspected &&= next.inspected;
  result.paths.push(...next.paths);
  for (const effect of next.consequences) result.consequences.add(effect);
}

export type Argument =
  | PathCapabilityAction
  | 'text'
  | 'number'
  | 'size'
  | 'range'
  | 'field'
  | 'format'
  | 'pattern'
  | 'encoding'
  | 'directory'
  | 'fileList'
  | 'program'
  | 'secret'
  | 'endpoint'
  | 'config'
  | 'expression';

export type Option = Argument | 'switch' | 'optional' | ConsequenceFlag;
type ConsequenceFlag = `!${Consequence}`;
export type Options = Readonly<Record<string, Option>>;
export interface Signature {
  positionals:
    | 'none'
    | 'read'
    | 'write'
    | 'delete'
    | 'text'
    | 'numbers'
    | 'pair'
    | 'first'
    | 'filter'
    | 'compare'
    | 'source'
    | 'copy'
    | 'move'
    | 'mode'
    | 'link'
    | 'command';
  options: Options;
  effect?: Consequence;
}

export function argument(result: Effects, kind: Argument, value: string) {
  switch (kind) {
    case 'read':
    case 'write':
    case 'delete':
    case 'execute':
      operand(result, kind, value);
      return;
    case 'fileList':
    case 'config':
      operand(result, 'read', value);
      result.consequences.add(kind === 'fileList' ? 'opaque' : 'execute');
      return;
    case 'directory':
      operand(result, 'write', value);
      return;
    case 'number':
      if (!/^[+-]?\d{1,12}$/.test(value)) result.inspected = false;
      return;
    case 'range':
      if (!/^\d*(?:-\d*)?(?:,\d*(?:-\d*)?)*$/.test(value) || !/\d/.test(value))
        result.inspected = false;
      return;
    case 'size':
      if (!/^[+-]?\d{1,12}(?:[bckmgtp]i?b?|%)?$/i.test(value)) result.inspected = false;
      return;
    case 'encoding':
      if (!/^[\w.-]+$/.test(value)) result.inspected = false;
      return;
    case 'field':
      if (!/^[\w.,%:+-]+$/.test(value)) result.inspected = false;
      return;
    case 'format':
      if (/[\r\n`$]/.test(value)) result.inspected = false;
      return;
    case 'pattern':
      if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value)) result.inspected = false;
      return;
    case 'text':
      return;
    case 'program':
      result.consequences.add('execute');
      return;
    case 'endpoint':
      result.consequences.add('remote');
      return;
    case 'secret':
      result.consequences.add('private');
      return;
    case 'expression':
      if (!simpleProjection(value)) result.consequences.add('opaque');
      return;
  }
}

function simpleProjection(filter: string) {
  const steps = filter.split('|');
  return (
    steps.length <= 16 &&
    steps.every((part) => {
      const step = part.trim();
      if (
        /^(?:length|keys|keys_unsorted|values|type|sort|unique|reverse|first|last|flatten|add|any|all|ascii_downcase|ascii_upcase|to_entries|from_entries|tostring|tonumber|@json|@csv|@tsv)$/.test(
          step,
        )
      )
        return true;
      if (step === '.') return true;
      return (
        /^(?:\.[A-Za-z_][\w-]*|\.?\[\d*\])\??$/.test(step) ||
        /^\.[\w-]+(?:\[\d*\])?(?:\.[\w-]+(?:\[\d*\])?)*$/.test(step)
      );
    })
  );
}
