const aliases: Record<string, string[]> = {
  command: ['Bash', 'PowerShell', 'exec_command'],
  bash: ['command', 'exec_command'],
  powershell: ['command'],
  task: ['Agent', 'spawn_agent'],
  read: ['Read', 'read_file'],
  edit: ['Edit', 'apply_patch'],
  write: ['Write', 'write_file'],
  web_fetch: ['WebFetch'],
  web_search: ['WebSearch'],
};

function expression(matcher: string) {
  const pattern = matcher.slice(1, -1);
  if (!pattern || pattern.length > 256 || /\\[1-9k]|\(\?(?!:)|\)[*+?{]|[{}]/u.test(pattern)) return;
  if ((pattern.match(/[*+?]/g)?.length ?? 0) > 2) return;
  try {
    return new RegExp(pattern, 'iu');
  } catch {
    return;
  }
}

export function validHookMatcher(matcher: string) {
  return !matcher.startsWith('/') || (matcher.endsWith('/') && !!expression(matcher));
}

export function wildcard(pattern: string, value: string) {
  if (!pattern || pattern === '*') return true;
  const glob = pattern.toLowerCase();
  const subject = value.toLowerCase();
  let index = 0;
  let cursor = 0;
  let star = -1;
  let restart = 0;
  while (cursor < subject.length) {
    if (glob[index] === '*') {
      star = index++;
      restart = cursor;
    } else if (glob[index] === '?' || glob[index] === subject[cursor]) {
      index++;
      cursor++;
    } else if (star >= 0) {
      index = star + 1;
      cursor = ++restart;
    } else return false;
  }
  while (glob[index] === '*') index++;
  return index === glob.length;
}

export function targetMatches(matcher: string, target: string) {
  if (!matcher || matcher === '*') return true;
  const names = [
    target,
    ...(Object.hasOwn(aliases, target.toLowerCase()) ? aliases[target.toLowerCase()]! : []),
  ];
  if (matcher.startsWith('/')) {
    const regex = expression(matcher);
    return names.some((name) => name.length <= 256 && regex?.test(name));
  }
  return matcher
    .split(/[|,]/)
    .some((part) => part.trim() && names.some((name) => wildcard(part.trim(), name)));
}
