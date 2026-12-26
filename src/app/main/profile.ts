import { isAbsolute, join } from 'node:path';
import { t } from '../../core/protocol/i18n';

export function profilePaths(appData: string, documents: string, env: NodeJS.ProcessEnv) {
  const name = env.NISYRO_PROFILE?.trim();
  const root = env.NISYRO_DATA_DIR?.trim();
  if (name && !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(name))
    throw new Error(t('settings.config_profile'));
  if (root && !isAbsolute(root)) throw new Error(t('settings.config_directory'));
  const suffix = name ? '-' + name : '';
  return {
    userData: join(root || appData, (root ? 'profile' : 'nisyro') + suffix),
    storage: join(root || documents, (root ? 'storage' : 'Nisyro') + suffix),
  };
}
