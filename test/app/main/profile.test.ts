import { expect, it } from 'vitest';
import { join, resolve } from 'node:path';
import { profilePaths } from '../../../src/app/main/profile';

it('preserves the default paths and separates the database and working files of named profiles', () => {
  const app = resolve('app');
  const docs = resolve('docs');
  const root = resolve('custom');
  expect(profilePaths(app, docs, {})).toEqual({
    userData: join(app, 'nisyro'),
    storage: join(docs, 'Nisyro'),
  });
  expect(profilePaths(app, docs, { NISYRO_PROFILE: 'work', NISYRO_DATA_DIR: root })).toEqual({
    userData: join(root, 'profile-work'),
    storage: join(root, 'storage-work'),
  });
  expect(() => profilePaths(app, docs, { NISYRO_PROFILE: '../user' })).toThrow();
  expect(() => profilePaths(app, docs, { NISYRO_DATA_DIR: '../custom' })).toThrow();
});
