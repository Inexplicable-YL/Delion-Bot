import { app, type BrowserWindow, dialog } from 'electron';
import { cp, lstat, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { builtinSkillsDirectory } from '../../../core/capabilities/skills';
import { DIAGNOSTICS_DIRECTORY } from '../../../core/data/diagnostics/paths';
import { hostPorts } from '../../../core/ports';
import { t } from '../../../core/protocol/i18n';
import { availablePath } from '../../workspace';
import type { BackupResult } from '../contract';
import { cacheDirectoryNames } from './cache';

const databaseFiles = new Set(['nisyro.db', 'nisyro.db-wal', 'nisyro.db-shm', 'nisyro.db-journal']);

function backupFolderName(now: Date) {
  const pad = (value: number) => String(value).padStart(2, '0');
  const date = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-');
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}`;
  return t('settings.nisyro_backup', { date, time });
}

function isInside(parent: string, child: string) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

async function skipLinks(source: string) {
  return !(await lstat(source)).isSymbolicLink();
}

async function skipCacheAndLinks(source: string) {
  if (cacheDirectoryNames.has(basename(source))) return false;
  return skipLinks(source);
}

export async function exportUserData(window: BrowserWindow | null): Promise<BackupResult> {
  const options = {
    title: t('settings.select_backup_save_location'),
    buttonLabel: t('settings.export_here'),
    properties: ['openDirectory', 'createDirectory'],
  } satisfies Electron.OpenDialogOptions;
  const picked = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options);
  const parent = picked.filePaths[0];
  if (picked.canceled || !parent) return { status: 'cancelled' };

  const dataDirectory = app.getPath('userData');
  const workspace = hostPorts().paths.storage();
  const skills = builtinSkillsDirectory();
  for (const source of [dataDirectory, workspace, skills]) {
    if (isInside(source, parent)) {
      return {
        status: 'failed',
        reason: t('settings.unable_to_save_to'),
      };
    }
  }

  const destination = availablePath(parent, backupFolderName(new Date()), true);
  const backupData = join(destination, t('settings.application_data'));
  await mkdir(backupData, { recursive: true });
  hostPorts()
    .database()
    .exec(`VACUUM INTO '${join(backupData, 'nisyro.db').replaceAll("'", "''")}'`);

  const skipped: string[] = [];
  for (const entry of await readdir(dataDirectory)) {
    if (
      databaseFiles.has(entry) ||
      entry === DIAGNOSTICS_DIRECTORY ||
      /^telemetry\.db(?:-(?:journal|shm|wal))?$/.test(entry)
    )
      continue;
    try {
      await cp(join(dataDirectory, entry), join(backupData, entry), {
        recursive: true,
        filter: skipCacheAndLinks,
      });
    } catch {
      skipped.push(entry);
    }
  }

  if (existsSync(workspace)) {
    try {
      await cp(workspace, join(destination, t('settings.working_directory')), {
        recursive: true,
        filter: skipLinks,
      });
    } catch {
      skipped.push(t('settings.working_directory'));
    }
  }
  if (existsSync(skills)) {
    try {
      await cp(skills, join(destination, t('settings.skills')), {
        recursive: true,
        filter: skipLinks,
      });
    } catch {
      skipped.push(t('settings.skills'));
    }
  }
  return { status: 'exported', path: destination, skipped };
}
