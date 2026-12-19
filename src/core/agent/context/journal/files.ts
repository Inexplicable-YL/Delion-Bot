import type { Operation } from './operations';
import { shortLabel } from '../text-navigation';

interface LineSelection {
  offset?: number;
  limit?: number;
  byteOffset?: number;
  view?: string;
}

export function fileOperation(item: Operation) {
  if (!item.args) return;
  switch (item.tool) {
    case 'write':
    case 'edit':
    case 'delete':
    case 'mkdir':
    case 'download_file':
      if (typeof item.args.path === 'string') return { path: item.args.path, change: true };
      return;
    case 'read': {
      const { path, offset, byteOffset, limit, inspect } = item.args;
      if (typeof path !== 'string') return;
      const selection: LineSelection = {};
      if (typeof offset === 'number') selection.offset = offset;
      if (typeof byteOffset === 'number') selection.byteOffset = byteOffset;
      if (typeof limit === 'number') selection.limit = limit;
      if (
        inspect &&
        typeof inspect === 'object' &&
        'view' in inspect &&
        typeof inspect.view === 'string'
      )
        selection.view = inspect.view;
      return { path, change: false, selection };
    }
    default:
      return;
  }
}

export function accessAddress(item: Operation) {
  return {
    ...(item.ref && { ref: item.ref }),
    ...(item.callOffset !== undefined && { callOffset: item.callOffset }),
    ...(item.recordedInput && { input: true }),
    ...(item.artifactOffset !== undefined && { artifactOffset: item.artifactOffset }),
  };
}

function writeStats(args: Record<string, unknown>) {
  const content = args.content;
  if (typeof content !== 'string') return;
  let lines = 0;
  for (let i = 0; i < content.length; i++) if (content[i] === '\n') lines++;
  if (content.length && !content.endsWith('\n')) lines++;
  return { bytes: Buffer.byteLength(content), lines };
}

function editStats(args: Record<string, unknown>) {
  const edits = Array.isArray(args.edits) ? args.edits : [args];
  let changes = 0;
  let before = 0;
  let after = 0;
  for (const edit of edits) {
    if (
      !edit ||
      typeof edit !== 'object' ||
      typeof edit.oldText !== 'string' ||
      typeof edit.newText !== 'string'
    )
      continue;
    changes++;
    before += Buffer.byteLength(edit.oldText);
    after += Buffer.byteLength(edit.newText);
  }
  if (changes) return { replacements: changes, bytesBefore: before, bytesAfter: after };
}

export function fileStats(item: Operation) {
  if (!item.args) return;
  if (item.tool === 'write') return writeStats(item.args);
  if (item.tool === 'edit') return editStats(item.args);
}

interface Access {
  last: Operation;
  reads: number;
  changes: number;
  issues: number;
  read?: Operation;
  change?: Operation;
  issue?: Operation;
  readAfterChange?: boolean;
}

export function fileAccess(operations: Iterable<Operation>) {
  const paths = new Map<string, Access>();
  for (const item of operations) {
    const file = fileOperation(item);
    if (!file) continue;
    const { path, change } = file;
    const entry: Access = paths.get(path) ?? { last: item, reads: 0, changes: 0, issues: 0 };
    entry.last = item;
    if (item.issue) {
      entry.issues++;
      entry.issue = item;
    } else if (change) {
      entry.changes++;
      entry.change = item;
      entry.readAfterChange = false;
    } else {
      entry.reads++;
      entry.read = item;
      if (entry.change) entry.readAfterChange = true;
    }
    paths.delete(path);
    paths.set(path, entry);
  }
  return paths;
}

export function accessSummary(path: string, entry: Access) {
  const { reads, changes, issues, read, change, issue, readAfterChange } = entry;
  return {
    path: shortLabel(path, 320),
    reads,
    changes,
    issues,
    ...(change && {
      lastChange: {
        tool: change.tool,
        timestamp: change.timestamp,
        ...accessAddress(change),
        ...fileStats(change),
      },
      readAfterChange,
    }),
    ...(read && {
      lastRead: {
        timestamp: read.timestamp,
        ...accessAddress(read),
        ...fileOperation(read)?.selection,
      },
    }),
    ...(issue && {
      lastIssue: {
        timestamp: issue.timestamp,
        tool: issue.tool,
        issue: issue.issue,
        ...accessAddress(issue),
      },
    }),
  };
}
