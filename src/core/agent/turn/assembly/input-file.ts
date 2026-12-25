import { constants, openSync, closeSync, fstatSync, lstatSync, readSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { t as i18nT } from '../../../protocol/i18n';
function invalid() {
  return new Error(i18nT('core.invalid_file_reference'));
}
function sameFile(expected: BigIntStats, current: BigIntStats) {
  return (
    expected.dev === current.dev &&
    expected.ino === current.ino &&
    expected.size === current.size &&
    expected.mtimeNs === current.mtimeNs &&
    expected.ctimeNs === current.ctimeNs
  );
}
function inspect(path: string, limit: number) {
  const file = lstatSync(path, { bigint: true });
  if (!file.isFile() || file.isSymbolicLink() || file.size > limit) throw invalid();
  return file;
}
export function inputFile(path: string, limit: number) {
  const expected = inspect(path, limit);
  const size = Number(expected.size);
  function verify() {
    if (!sameFile(expected, inspect(path, limit))) throw invalid();
  }
  function read() {
    verify();
    const fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const before = fstatSync(fd, { bigint: true });
      if (!before.isFile() || !sameFile(expected, before)) throw invalid();
      const data = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const n = readSync(fd, data, offset, Math.min(size - offset, 1024 * 1024), offset);
        if (!n) throw invalid();
        offset += n;
      }
      if (!sameFile(expected, fstatSync(fd, { bigint: true }))) throw invalid();
      verify();
      return data;
    } finally {
      closeSync(fd);
    }
  }
  return { size, verify, read };
}
