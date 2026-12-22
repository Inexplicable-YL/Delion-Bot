const INSPECTION_PROGRAMS = new Set<string>([
  'cat',
  'cut',
  'false',
  'grep',
  'head',
  'id',
  'ls',
  'nl',
  'paste',
  'pwd',
  'rev',
  'seq',
  'stat',
  'tail',
  'tr',
  'true',
  'uname',
  'wc',
  'whoami',
]);

export function isInspectionCandidate(command: readonly string[]): boolean {
  const key = command[0];
  if (key === undefined) return false;

  if (INSPECTION_PROGRAMS.has(key)) return true;

  switch (key) {
    case 'base64':
      return isSafeBase64(command);
    case 'find':
    case 'rg':
      return true;
    case 'sed':
      return isSafeSed(command);
    default:
      return false;
  }
}

export const POWERSHELL_READ_ONLY_COMMANDS = new Set([
  'get-childitem',
  'gci',
  'ls',
  'dir',
  'pwd',
  'type',
  'cat',
  'gc',
  'sls',
  'get-filehash',
  'get-content',
  'get-item',
  'get-location',
  'measure-object',
  'resolve-path',
  'select-string',
  'test-path',
]);

const POWERSHELL_SINGLE_QUOTES = "'\u2018\u2019\u201A\u201B";
const POWERSHELL_DOUBLE_QUOTES = '"\u201C\u201D\u201E';
const POWERSHELL_DASHES = '\u2013\u2014\u2015';

export function tokenizeSimplePowerShell(command: string): string[] | undefined {
  const tokens: string[] = [];
  let token = '';
  let started = false;
  let quote: 'single' | 'double' | undefined;
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index]!;
    if (character === '\r' || character === '\n') return undefined;
    if (quote) {
      const closes =
        quote === 'single'
          ? POWERSHELL_SINGLE_QUOTES.includes(character)
          : POWERSHELL_DOUBLE_QUOTES.includes(character);
      if (closes) {
        quote = undefined;
      } else {
        if (quote === 'double' && (character === '$' || character === '`')) return undefined;
        token += character;
      }
      continue;
    }
    if (POWERSHELL_SINGLE_QUOTES.includes(character)) {
      quote = 'single';
      started = true;
      continue;
    }
    if (POWERSHELL_DOUBLE_QUOTES.includes(character)) {
      quote = 'double';
      started = true;
      continue;
    }
    if (/\s/.test(character)) {
      if (token) tokens.push(token);
      token = '';
      started = false;
      continue;
    }
    if (';|><&{}()=`$'.includes(character)) return undefined;

    token += !started && POWERSHELL_DASHES.includes(character) ? '-' : character;
    started = true;
  }
  if (quote) return undefined;
  if (token) tokens.push(token);
  return tokens;
}

function isSafeBase64(command: readonly string[]): boolean {
  const UNSAFE = new Set(['-o', '--output']);
  return !command
    .slice(1)
    .some((arg) => UNSAFE.has(arg) || arg.startsWith('--output=') || /^-[^-]*o/.test(arg));
}

function isSafeSed(command: readonly string[]): boolean {
  return (
    command.length <= 4 &&
    !command[3]?.startsWith('-') &&
    command[1] === '-n' &&
    isValidSedNArg(command[2])
  );
}

function isValidSedNArg(arg: string | undefined): boolean {
  if (arg === undefined) return false;
  if (!arg.endsWith('p')) return false;
  const core = arg.slice(0, -1);
  const parts = core.split(',');
  const isNum = (s: string): boolean => s.length > 0 && /^[0-9]+$/.test(s);
  if (parts.length === 1) return isNum(parts[0]!);
  if (parts.length === 2) return isNum(parts[0]!) && isNum(parts[1]!);
  return false;
}
