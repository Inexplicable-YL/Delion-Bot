import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';

let database: DatabaseSync;

import { provideTestHostPorts } from '../../../core/host-mock';
import {
  savedPendingInstall,
  setPendingInstall,
} from '../../../../src/modules/update/main/pending-install';

provideTestHostPorts({ database: () => database as never });

beforeEach(() => {
  database = new DatabaseSync(':memory:');
  database.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
});

describe('pending update install', () => {
  it('remembers a deferred install and forgets it once installed', () => {
    expect(savedPendingInstall()).toBe(false);
    expect(setPendingInstall(true)).toBe(true);
    expect(savedPendingInstall()).toBe(true);
    expect(setPendingInstall(false)).toBe(false);
    expect(savedPendingInstall()).toBe(false);
  });

  it('treats a corrupted value as nothing pending rather than trying to install', () => {
    database.prepare("INSERT INTO workspace_settings VALUES ('pending-install', 'yes')").run();
    expect(savedPendingInstall()).toBe(false);
  });
});
