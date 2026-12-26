import { userPreferences } from './preferences';
import { inheritedEnvironment } from './inherited-environment';

export function commandEnvironment(source: NodeJS.ProcessEnv = process.env) {
  const env = inheritedEnvironment(source);
  const changes = userPreferences().environment;
  if (process.platform === 'win32') {
    const overridden = new Set(Object.keys(changes).map((name) => name.toUpperCase()));
    for (const key of Object.keys(env)) if (overridden.has(key.toUpperCase())) delete env[key];
  }
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) delete env[name];
    else env[name] = value;
  }
  return env;
}
