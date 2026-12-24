import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';

export function diskName(name: string) {
  let sanitized = '';
  for (let index = 0; index < name.length; index += 1) {
    const character = name.charAt(index);
    sanitized +=
      character.charCodeAt(0) <= 0x1f || '<>:"/\\|?*'.includes(character) ? '_' : character;
  }
  let value = sanitized.replace(/[. ]+$/g, '').trim();
  if (!value) value = 'untitled';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) value = `_${value}`;
  return value;
}

export function availablePath(parent: string, name: string, folder = false) {
  const safe = diskName(name);
  const extension = folder ? '' : extname(safe);
  const stem = extension ? safe.slice(0, -extension.length) : safe;
  let path = join(parent, safe);
  for (let index = 2; existsSync(path); index += 1)
    path = join(parent, `${stem} (${index})${extension}`);
  return path;
}
