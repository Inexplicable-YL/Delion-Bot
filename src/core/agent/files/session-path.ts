import { t as i18nT } from '../../protocol/i18n';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function resolveSessionFile(cwd: string, rawPath: string): string {
  const target = resolve(cwd, rawPath);
  if (!existsSync(target)) throw new Error(i18nT('core.file_does_not_exist_2'));
  return target;
}
