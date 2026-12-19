import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { posix, win32 } from 'node:path';
import { fileLists } from '../checkpoint';
import { branchOperations, type Operation } from '../journal/operations';
import { fileOperation } from '../journal/files';

export type Location = { line: number } | { byteOffset: number };
interface Target {
  path: string;
  relative: string;
  modified: boolean;
  order: number;
  lastRead?: Operation;
  location?: Location;
  source?: 'read' | 'edit';
  deleted?: boolean;
}

function readLocation(item: Operation): Location | undefined {
  const range = fileOperation(item)?.selection;
  if (!range) return;
  if (range.byteOffset !== undefined) return { byteOffset: range.byteOffset };
  if (range.view) {
    const selection = item.args?.inspect;
    if (
      selection &&
      typeof selection === 'object' &&
      'line' in selection &&
      typeof selection.line === 'number'
    )
      return { line: selection.line };
    return;
  }
  return { line: range.offset ?? 1 };
}

function editedLocation(read: Operation, edit: Operation): Location | undefined {
  const oldText = edit.args?.oldText;
  if (typeof oldText !== 'string' || !oldText || !read.result || read.args?.inspect) return;
  const text = read.result.content.find((block) => block.type === 'text')?.text;
  if (!text) return;
  const at = text.indexOf(oldText);
  if (at < 0 || text.indexOf(oldText, at + 1) !== -1) return;
  const start = readLocation(read);
  if (!start) return;
  const replacement = edit.args?.newText;
  let shared = 0;
  if (typeof replacement === 'string') {
    while (shared < oldText.length && oldText[shared] === replacement[shared]) shared++;
  }
  if ('byteOffset' in start)
    return { byteOffset: start.byteOffset + Buffer.byteLength(text.slice(0, at + shared)) };
  let line = start.line;
  for (let i = 0; i < at + shared; i++) if (text[i] === '\n') line++;
  return { line };
}

function updateTarget(target: Target, item: Operation, order: number) {
  target.order = order;
  if (item.tool === 'delete') {
    target.deleted = true;
    target.lastRead = undefined;
    target.location = undefined;
    target.source = undefined;
    return;
  }
  target.deleted = false;
  if (item.tool === 'read') {
    const location = readLocation(item);
    if (!location) return;
    target.lastRead = item;
    target.location = location;
    target.source = 'read';
  } else if (item.tool === 'edit') {
    const edited = target.lastRead && editedLocation(target.lastRead, item);
    if (edited) {
      target.location = edited;
      target.source = 'edit';
    }
    target.lastRead = undefined;
  } else {
    target.location = undefined;
    target.source = undefined;
    target.lastRead = undefined;
  }
}

export function recoveryTargets(
  root: string,
  remote: boolean,
  details: unknown,
  branch: readonly SessionEntry[],
) {
  const files = fileLists.safeParse(details);
  if (!files.success) return [];
  const paths = remote || process.platform !== 'win32' ? posix : win32;
  const normalize = (value: string) => {
    const relative = paths.relative(root, paths.resolve(root, value));
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith('..' + paths.sep) ||
      paths.isAbsolute(relative)
    )
      return;
    if (paths === posix && relative.includes('\\')) return;
    return relative.replaceAll('\\', '/');
  };
  const key = (relative: string) => (paths === win32 ? relative.toLowerCase() : relative);
  const targets = new Map<string, Target>();
  for (const [modified, list] of [
    [false, files.data.readFiles],
    [true, files.data.modifiedFiles],
  ] as const) {
    for (const path of list) {
      const relative = normalize(path);
      if (!relative) continue;
      targets.set(key(relative), {
        path: paths.join(root, relative),
        relative,
        modified,
        order: targets.size,
      });
    }
  }
  if (!targets.size) return [];
  const end = branch.findLastIndex((entry) => entry.type === 'compaction');
  const before = end === -1 ? branch : branch.slice(0, end);
  const start = before.findLastIndex(
    (entry) =>
      entry.type === 'compaction' ||
      entry.type === 'branch_summary' ||
      entry.type === 'context_edit',
  );
  let order = targets.size;
  for (const item of branchOperations(before.slice(start + 1))) {
    if (item.issue || item.status !== 'ok') continue;
    const file = fileOperation(item);
    if (!file) continue;
    const relative = normalize(file.path);
    if (!relative) continue;
    const target = targets.get(key(relative));
    if (target) updateTarget(target, item, ++order);
  }
  return [...targets.values()]
    .filter((target) => !target.deleted)
    .sort(
      (a, b) =>
        Number(b.order > targets.size) - Number(a.order > targets.size) ||
        Number(b.modified) - Number(a.modified) ||
        b.order - a.order,
    )
    .slice(0, 4)
    .map(({ path, relative, location, source }) => ({ path, relative, location, source }));
}
