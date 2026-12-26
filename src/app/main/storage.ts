import { profilePaths } from './profile';
import { getDatabase } from './database';
import { hostPorts } from '../../core/ports';

export function storageDirectory() {
  const row = getDatabase()
    .prepare("SELECT value FROM workspace_settings WHERE key='directory'")
    .get() as { value: string } | undefined;
  const paths = hostPorts().paths;
  const smoke =
    process.argv.includes('--smoke-test') || process.argv.includes('--terminal-smoke-test');
  return (
    row?.value ??
    profilePaths(paths.userData(), paths.documents(), smoke ? {} : process.env).storage
  );
}

export function writeStorage(path: string): void {
  getDatabase()
    .prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('directory', ?)")
    .run(path);
}
