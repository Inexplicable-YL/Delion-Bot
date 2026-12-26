import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { profilePaths } from '../../src/app/main/profile.ts';
import { inspectSettings } from '../../src/modules/settings/index.ts';

const appData =
  process.platform === 'win32'
    ? (process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'))
    : join(homedir(), 'Library', 'Application Support');
const { userData } = profilePaths(appData, join(homedir(), 'Documents'), process.env);
const projectRoot = process.argv[2] ? resolve(process.argv[2]) : undefined;
const path = join(userData, 'nisyro.db');
function databaseValue() {
  if (!existsSync(path)) return;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const value = db
      .prepare("SELECT value FROM workspace_settings WHERE key='session-preferences'")
      .get()?.value;
    return typeof value === 'string' ? value : undefined;
  } finally {
    db.close();
  }
}
const { files, fields, issues } = inspectSettings({
  userData,
  projectRoot,
  databaseValue: databaseValue(),
});
const report = {
  userData,
  projectRoot,
  files: files.map(({ scope, path, revision, active, issues }) => ({
    scope,
    path,
    sha256: revision,
    active,
    issues,
  })),
  fields: fields.map(({ key, source, variable }) => ({ key, source, variable })),
  issues,
};
console.log(JSON.stringify(report, null, 2));
if (issues.length || files.some((file) => file.issues.length)) process.exitCode = 1;
