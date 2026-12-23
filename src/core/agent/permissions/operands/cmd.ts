import { argument, effects, operand, type Effects } from './effects';

const queries: Readonly<Record<string, RegExp>> = {
  dir: /^\/(?:-?[bcdenpqswrxl4]|[aot](?::?[-a-z]+)?)$/i,
  type: /^\/\?$/,
  ver: /^\/\?$/,
  vol: /^\/\?$/,
  whoami: /^\/(?:user|groups|priv|all|nh|upn|fqdn|logonid)$/i,
  where: /^\/[qft]$/i,
  tree: /^\/[fa]$/i,
  fc: /^\/(?:[abclntuw]|lb\d+|\d+|off(?:line)?)$/i,
  comp: /^\/(?:[dacln]|n=\d+|off(?:line)?)$/i,
  find: /^\/(?:[vicn]|off(?:line)?)$/i,
  findstr: /^\/(?:[bilnoprsvxme]|off(?:line)?|a:[0-9a-f]{2})$/i,
  attrib: /^\/[sdl]$/i,
  chdir: /^\/\?$/,
  cd: /^\/\?$/,
  more: /^\/(?:[ecps]|t\d+)$/i,
  sort: /^\/(?:r|rec|unique)$/i,
  hostname: /^\/\?$/,
  driverquery: /^\/(?:nh|si|v)$/i,
  tasklist: /^\/(?:nh|v|svc|apps|m)$/i,
  systeminfo: /^\/nh$/i,
};

function query(name: string, args: readonly string[], accepted: RegExp) {
  const result = effects();
  let pattern = name === 'find' || name === 'findstr';
  let files = 0;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (accepted.test(arg)) continue;
    if (name === 'findstr') {
      if (/^\/c:.+/i.test(arg)) {
        pattern = false;
        continue;
      }
      if (/^\/g:.+/i.test(arg)) {
        pattern = false;
        operand(result, 'read', arg.slice(3));
        continue;
      }
      if (/^\/f:.+/i.test(arg)) {
        argument(result, 'fileList', arg.slice(3));
        continue;
      }
      if (/^\/d:.+/i.test(arg)) {
        for (const directory of arg.slice(3).split(';')) operand(result, 'read', directory);
        continue;
      }
    }
    if (name === 'sort' && /^\/(?:o|ou|out|outp|outpu|output|t|te|tem|temp)$/i.test(arg)) {
      operand(result, 'write', args[++index] ?? '');
      continue;
    }
    if (name === 'where' && /^\/r$/i.test(arg)) {
      const directory = args[++index];
      if (!directory) return result;
      operand(result, 'read', directory);
      continue;
    }
    if (
      (name === 'tasklist' ||
        name === 'driverquery' ||
        name === 'systeminfo' ||
        name === 'whoami') &&
      /^\/fo$/i.test(arg)
    ) {
      if (!/^(?:list|csv|table)$/i.test(args[++index] ?? '')) return result;
      continue;
    }
    if (name === 'tasklist' && /^\/fi$/i.test(arg)) {
      if (!args[++index]) return result;
      continue;
    }
    if (arg.startsWith('/')) return result;
    if (name === 'attrib' && /^[+-]/.test(arg)) {
      result.consequences.add('access');
      continue;
    }
    if (pattern) {
      pattern = false;
      continue;
    }
    if (name === 'where' && /[:;]/.test(arg)) return result;
    files++;
    operand(result, 'read', arg);
  }
  if (pattern) return result;
  if ((name === 'fc' || name === 'comp') && files !== 2) return result;
  if (
    files &&
    ['cd', 'chdir', 'whoami', 'hostname', 'ver', 'driverquery', 'tasklist', 'systeminfo'].includes(
      name,
    )
  )
    return result;
  if (name === 'type' && !files) return result;
  result.inspected = !result.consequences.size;
  return result;
}

function copyCommand(result: Effects, name: string, args: readonly string[]) {
  const robocopy = name === 'robocopy';
  let remove = name === 'move' || name === 'ren' || name === 'rename';
  let purge = false;
  const files: string[] = [];
  for (const token of args) {
    if (!token.startsWith('/')) {
      files.push(token);
      continue;
    }
    if (/^\/(?:mov|move)$/i.test(token)) remove = true;
    if (/^\/(?:mir|purge)$/i.test(token)) purge = true;
    if (/^\/(?:copyall|sec|secfix|b|zb)$/i.test(token) && robocopy)
      result.consequences.add('access');
    const match = /^\/(log\+?|unilog\+?|save|job|exclude):(.+)$/i.exec(token);
    if (!match) continue;
    const value = match[2]!;
    switch (match[1]!.toLowerCase()) {
      case 'exclude':
        for (const path of value.split('+')) operand(result, 'read', path);
        break;
      case 'job':
        argument(result, 'config', value);
        break;
      default:
        operand(result, 'write', value);
    }
  }
  const destination = robocopy ? files[1] : files.length > 1 ? files.at(-1) : '.';
  const sources = robocopy || files.length === 1 ? files.slice(0, 1) : files.slice(0, -1);
  for (const source of sources) {
    for (const part of source.split('+')) operand(result, remove ? 'delete' : 'read', part);
  }
  if (destination) operand(result, 'write', destination);
  if (purge || remove) result.consequences.add('delete');
  result.consequences.add('write');
}

export function cmdEffects(name: string, args: readonly string[]) {
  const accepted = Object.hasOwn(queries, name) ? queries[name] : undefined;
  if (accepted) return query(name, args, accepted);
  const result = effects();
  const files = args.filter((arg) => !arg.startsWith('/'));
  switch (name) {
    case 'copy':
    case 'xcopy':
    case 'robocopy':
    case 'move':
    case 'ren':
    case 'rename':
      copyCommand(result, name, args);
      break;
    case 'mkdir':
    case 'md':
      for (const path of files) operand(result, 'write', path);
      break;
    case 'rmdir':
    case 'rd':
    case 'del':
    case 'erase':
      for (const path of files) operand(result, 'delete', path);
      break;
    case 'mklink':
      if (files[0]) operand(result, 'write', files[0]);
      if (files[1]) operand(result, 'read', files[1]);
      result.consequences.add('access');
      break;
    case 'expand':
    case 'extrac32':
    case 'compact':
    case 'replace':
    case 'makecab':
      if (files[0]) operand(result, 'read', files[0]);
      if (files.length > 1) operand(result, 'write', files.at(-1)!);
      result.consequences.add('write');
      break;
    case 'certutil': {
      const action = args[0]?.toLowerCase();
      if (
        action === '-hashfile' &&
        args[1] &&
        args.length <= 3 &&
        (!args[2] || /^(?:md[245]|sha(?:1|256|384|512))$/i.test(args[2]))
      ) {
        result.inspected = true;
        operand(result, 'read', args[1]);
      } else if (action && ['-encode', '-decode', '-encodehex', '-decodehex'].includes(action)) {
        if (args[1]) operand(result, 'read', args[1]);
        if (args[2]) operand(result, 'write', args[2]);
        result.consequences.add('write');
      } else result.consequences.add('private');
      break;
    }
    case 'reg': {
      const verb = files[0]?.toLowerCase();
      if (verb === 'export' || verb === 'save') {
        if (files[2]) operand(result, 'write', files[2]);
        result.consequences.add('private');
      } else if (verb === 'query' || verb === 'compare') result.consequences.add('private');
      else result.consequences.add('access');
      break;
    }
    case 'set':
      if (!args.length || !args.some((arg) => arg.includes('=')))
        result.consequences.add('private');
      else result.consequences.add('opaque');
      break;
    case 'call':
    case 'start':
    case 'for':
    case 'wscript':
    case 'cscript':
    case 'rundll32':
    case 'mshta':
    case 'regsvr32':
    case 'wmic':
      result.consequences.add('execute');
      break;
    default:
      return;
  }
  return result;
}
