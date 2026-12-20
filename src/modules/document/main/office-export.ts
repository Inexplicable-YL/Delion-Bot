import { t as i18nT } from '../../../core/protocol/i18n';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { hostPorts } from '../../../core/ports';
import { resourceResolver } from '../../../core/capabilities/resources';
import { availablePath, createWorkspaceEntry } from '../../workspace';
import {
  readOfficeExportLink,
  writeOfficeExportLink,
  type OfficeExportLink,
} from '../../workspace';
import { classifyOfficeFile } from './office-parse';
import { resourceRefSchema, type ResourceRef } from '../../workspace/contract';
import type { OfficeExportProgress } from '../contract';

const EXPORT_FOLDER_NAME = 'document.preview_export';
const EXPORT_FOLDER_SETTING = 'preview-export-folder';
const EXPORT_TIMEOUT_MS = 5 * 60 * 1000;

const powerShellScript = [
  "$ErrorActionPreference = 'Stop'",
  '$code = 1',
  "$message = ''",
  '$app = $null',
  'try {',
  '  $app = New-Object -ComObject PowerPoint.Application',
  '  $presentation = $app.Presentations.Open($env:NISYRO_PPTX_INPUT, -1, 0, 0)',
  '  try {',
  '    $presentation.SaveAs($env:NISYRO_PPTX_OUTPUT, 32)',
  '    $code = 0',
  '  } finally {',
  '    $presentation.Close()',
  '  }',
  '} catch {',
  '  $message = $_.Exception.Message',
  '} finally {',
  '  if ($null -ne $app) {',
  '    $app.Quit()',
  '  }',
  '}',
  'if ($code -ne 0) {',
  '  [Console]::Error.WriteLine($message)',
  '}',
  'exit $code',
].join('\n');

function convertToPdf(input: string, output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(powerShellScript, 'utf16le').toString('base64');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        env: { ...process.env, NISYRO_PPTX_INPUT: input, NISYRO_PPTX_OUTPUT: output },
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    let stderr = '';
    let settled = false;
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      if (child.pid) {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      }
      child.kill();
      finish(new Error(i18nT('document.export_timeout_powerpoint_has')));
    }, EXPORT_TIMEOUT_MS);
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', (error) =>
      finish(new Error(i18nT('document.unable_to_start_powershell', { value0: error.message }))),
    );
    child.once('close', (code) => {
      if (code !== 0) {
        finish(new Error(friendlyPowerShellError(stderr, code)));
        return;
      }
      finish(existsSync(output) ? null : new Error(i18nT('document.the_export_did_not')));
    });
  });
}

function friendlyPowerShellError(stderr: string, code: number | null): string {
  if (/80040154|class not registered|没有注册类/i.test(stderr))
    return i18nT('document.powerpoint_not_detected_please');
  const detail = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
  return detail
    ? i18nT('document.powerpoint_export_failed', { value0: detail })
    : i18nT('document.powerpoint_export_failed_exit', {
        value0: code,
      });
}

function ensureExportFolder(): { id: string; path: string } {
  const db = hostPorts().database();
  const row = (id: string) =>
    db
      .prepare("SELECT id, local_path AS path FROM workspace_entries WHERE id=? AND kind='folder'")
      .get(id) as { id: string; path: string | null } | undefined;
  const usable = (item: { id: string; path: string | null } | undefined) => {
    if (item?.path && existsSync(item.path)) return { id: item.id, path: item.path };
    return undefined;
  };
  const stored = db
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(EXPORT_FOLDER_SETTING) as { value: string } | undefined;
  const folder =
    usable(stored ? row(stored.value) : undefined) ??
    usable(
      db
        .prepare(
          "SELECT id, local_path AS path FROM workspace_entries WHERE parent_id IS NULL AND name=? AND kind='folder' LIMIT 1",
        )
        .get(i18nT(EXPORT_FOLDER_NAME)) as { id: string; path: string | null } | undefined,
    ) ??
    usable(
      row(
        createWorkspaceEntry({ parentId: null, name: i18nT(EXPORT_FOLDER_NAME), kind: 'folder' })
          .id,
      ),
    );
  if (!folder) throw new Error(i18nT('document.unable_to_create_preview'));
  db.prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)').run(
    EXPORT_FOLDER_SETTING,
    folder.id,
  );
  return folder;
}

function registerExportEntry(
  folderId: string,
  previousEntryId: string | undefined,
  path: string,
): string {
  const db = hostPorts().database();
  const now = new Date().toISOString();
  if (
    previousEntryId &&
    db.prepare('SELECT 1 FROM workspace_entries WHERE id=?').get(previousEntryId)
  ) {
    db.prepare('UPDATE workspace_entries SET name=?, local_path=?, updated_at=? WHERE id=?').run(
      basename(path),
      path,
      now,
      previousEntryId,
    );
    return previousEntryId;
  }
  const id = randomUUID();
  db.prepare(
    `INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, updated_at)
     VALUES (?, ?, ?, 'file', ?, ?)`,
  ).run(id, folderId, basename(path), path, now);
  return id;
}

let conversionQueue: Promise<unknown> = Promise.resolve();
function enqueueConversion(run: () => Promise<void>): Promise<void> {
  const work = conversionQueue.then(run, run);
  conversionQueue = work.catch(() => {});
  return work;
}

async function runOfficeExport(
  ref: Extract<ResourceRef, { id: unknown }>,
  sourcePath: () => Promise<string>,
  onProgress: (progress: OfficeExportProgress) => void,
): Promise<void> {
  onProgress({ phase: 'preparing' });
  const path = await sourcePath();
  if ((await classifyOfficeFile(path)) !== 'pptx')
    throw new Error(i18nT('document.only_supports_exporting_powerpoint'));
  const stats = statSync(path);
  const folder = ensureExportFolder();
  const pdfName = `${basename(path, extname(path))}.pdf`;
  const previous = readOfficeExportLink(ref.type, String(ref.id));
  const target =
    previous && existsSync(previous.path) ? previous.path : availablePath(folder.path, pdfName);
  const temporary = `${target}.${randomUUID()}.part.pdf`;
  try {
    await enqueueConversion(async () => {
      onProgress({ phase: 'converting' });
      const poll = setInterval(() => {
        try {
          const stats = statSync(temporary);
          if (stats.isFile()) onProgress({ phase: 'writing', bytes: stats.size });
        } catch {}
      }, 1500);
      try {
        await convertToPdf(path, temporary);
      } finally {
        clearInterval(poll);
      }
    });
    renameSync(temporary, target);
  } catch (error) {
    try {
      if (existsSync(temporary)) unlinkSync(temporary);
    } catch {}
    throw error;
  }
  const entryId = registerExportEntry(folder.id, previous?.entryId, target);
  const link: OfficeExportLink = {
    entryId,
    path: target,
    version: `${stats.mtimeMs}-${stats.size}`,
    exportedAt: new Date().toISOString(),
  };
  writeOfficeExportLink(ref.type, String(ref.id), link);
}

const inFlight = new Map<string, Promise<void>>();

export function exportOfficePdf(
  ref: unknown,
  onProgress?: (progress: OfficeExportProgress) => void,
): Promise<void> {
  if (process.platform !== 'win32')
    return Promise.reject(new Error(i18nT('document.the_current_platform_does')));
  const parsed = resourceRefSchema.parse(ref);
  const { path } = resourceResolver(parsed.type);
  if (!path || !('id' in parsed)) throw new Error(i18nT('document.only_supports_profile_files'));
  const key = `${parsed.type}:${parsed.id}`;
  const existing = inFlight.get(key);
  if (existing) return existing;
  const work = runOfficeExport(parsed, () => path(parsed), onProgress ?? (() => {})).finally(() =>
    inFlight.delete(key),
  );
  inFlight.set(key, work);
  return work;
}
