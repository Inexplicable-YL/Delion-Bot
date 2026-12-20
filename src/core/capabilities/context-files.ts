import { t as i18nT } from '../protocol/i18n';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { hostPorts } from '../ports';

export const CONTEXT_FILE_NAMES = [
  'AGENTS.override.md',
  'AGENTS.md',
  'AGENTS.MD',
  'CLAUDE.md',
  'CLAUDE.MD',
];

export function globalContextFiles(): { path: string; content: string }[] {
  const directory = join(hostPorts().paths.home(), '.agents');
  for (const name of CONTEXT_FILE_NAMES) {
    const path = join(directory, name);
    if (!existsSync(path)) continue;
    try {
      if (!statSync(path).isFile()) continue;
      const content = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
      return content.trim() ? [{ path, content }] : [];
    } catch (error) {
      console.warn(
        i18nT('core.agent_unable_to_read', {
          value0: path,
        }),
        error,
      );
    }
  }
  return [];
}
