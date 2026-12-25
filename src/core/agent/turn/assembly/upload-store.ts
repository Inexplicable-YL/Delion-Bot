import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { t as i18nT } from '../../../protocol/i18n';
interface SavePolicy {
  directory: string;
  reserved: (stem: string) => boolean;
  write: (target: string, save: () => void) => void;
}
function fileName(name: string, reserved: SavePolicy['reserved']) {
  const extension = /\.[A-Za-z0-9]{1,12}$/.exec(name)?.[0] ?? '';
  const stem = name
    .slice(0, name.length - extension.length)
    .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_')
    .slice(0, 80)
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/[. ]+$/, '');
  const base = stem && !reserved(stem) && !/^git~\d+$/i.test(stem) ? stem : '_' + stem;
  return (index: number) => base + (index === 1 ? '' : ' (' + index + ')') + extension;
}
function digest(data: Buffer) {
  return createHash('sha256').update(data).digest('hex');
}
function sameContents(path: string, bytes: Buffer, hash: () => string) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return 'absent';
  if (!file.isFile() || file.isSymbolicLink() || file.size !== bytes.length || file.nlink !== 1)
    return 'different';
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const before = fstatSync(fd);
    if (
      !before.isFile() ||
      before.size !== file.size ||
      before.dev !== file.dev ||
      before.ino !== file.ino
    )
      return 'different';
    const buffer = Buffer.alloc(Math.min(bytes.length, 64 * 1024));
    const existing = createHash('sha256');
    let cursor = 0;
    while (cursor < bytes.length) {
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, bytes.length - cursor), cursor);
      if (!count) return 'different';
      existing.update(buffer.subarray(0, count));
      cursor += count;
    }
    const after = fstatSync(fd);
    if (
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs
    )
      return 'different';
    return existing.digest('hex') === hash() ? 'same' : 'different';
  } finally {
    closeSync(fd);
  }
}
function uploadRoot(directory: string) {
  const uploads = join(directory, 'uploads');
  mkdirSync(uploads, { recursive: true });
  const stats = lstatSync(uploads);
  if (
    !stats.isDirectory() ||
    stats.isSymbolicLink() ||
    relative(realpathSync(directory), realpathSync(uploads)) !== 'uploads'
  )
    throw new Error(i18nT('core.invalid_file_reference'));
  return uploads;
}
export function saveInputFile(policy: SavePolicy, name: string, bytes: Buffer) {
  const uploads = uploadRoot(policy.directory);
  const filename = fileName(name, policy.reserved);
  let computed: string | undefined;
  const hash = () => (computed ??= digest(bytes));
  for (let copy = 1; copy <= 4096; copy++) {
    const target = join(uploads, filename(copy));
    const state = sameContents(target, bytes, hash);
    if (state === 'same') return target;
    if (state === 'different') continue;
    try {
      policy.write(target, () => writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 }));
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(i18nT('core.invalid_file_reference'));
}
