import { shortLabel, sourceLines } from '../text-navigation';
import { collectPage, includesQuery, type PageOptions } from './page';

interface FileChange {
  file: string;
  previous?: string;
  offset: number;
  end: number;
  added: number;
  removed: number;
  hunks: number;
  binary?: boolean;
  status?: 'added' | 'deleted' | 'renamed' | 'copied';
}

interface Hunk {
  file: string;
  offset: number;
  end: number;
  context: string;
  originalLine: number;
  originalCount: number;
  newLine: number;
  newCount: number;
  added: number;
  removed: number;
}

function fileName(header: string) {
  return shortLabel(header.split('\t', 1)[0]!.replace(/^[ab]\//, ''), 256);
}

export function* patchSections(text: string): Generator<Hunk | FileChange> {
  let file: FileChange | undefined;
  let hunk: Hunk | undefined;
  let oldPath: string | undefined;
  let consumed = 0;
  for (const row of sourceLines(text)) {
    const { body, start } = row;
    const git = body.startsWith('diff --git ');
    const unified =
      body.startsWith('--- ') &&
      text.startsWith('+++ ', row.end) &&
      (!file || file.hunks > 0 || file.binary) &&
      (!hunk ||
        (consumed + hunk.added >= hunk.newCount && consumed + hunk.removed >= hunk.originalCount));
    if (git || unified) {
      if (hunk) yield { ...hunk, end: start };
      if (file) yield { ...file, end: start };
      hunk = undefined;
      oldPath = undefined;
      const name = git ? body.slice(body.lastIndexOf(' b/') + 1) : body.slice(4);
      file = {
        file: fileName(name),
        offset: start,
        end: text.length,
        added: 0,
        removed: 0,
        hunks: 0,
      };
    }
    if (!file) continue;
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)/.exec(body);
    if (header) {
      if (hunk) yield { ...hunk, end: start };
      hunk = {
        file: file.file,
        offset: start,
        end: text.length,
        originalLine: Number(header[1]),
        originalCount: Number(header[2] ?? 1),
        newLine: Number(header[3]),
        newCount: Number(header[4] ?? 1),
        context: shortLabel(header[5]!.trim(), 256),
        added: 0,
        removed: 0,
      };
      consumed = 0;
      file.hunks++;
      continue;
    }
    if (hunk) {
      if (body.startsWith('+')) {
        file.added++;
        hunk.added++;
      } else if (body.startsWith('-')) {
        file.removed++;
        hunk.removed++;
      } else if (body.startsWith(' ')) consumed++;
      continue;
    }
    if (body.startsWith('--- ')) {
      oldPath = fileName(body.slice(4));
    } else if (body.startsWith('+++ ') && oldPath) {
      const path = fileName(body.slice(4));
      if (oldPath === '/dev/null') file.status = 'added';
      else if (path === '/dev/null') file.status = 'deleted';
      else if (path !== oldPath) file.previous = oldPath;
      file.file = path === '/dev/null' ? oldPath : path;
    } else if (body.startsWith('Binary files ') || body === 'GIT binary patch') file.binary = true;
    else if (body.startsWith('new file mode ')) file.status = 'added';
    else if (body.startsWith('deleted file mode ')) file.status = 'deleted';
    else if (body.startsWith('rename from ') || body.startsWith('copy from ')) {
      file.status = body.startsWith('copy') ? 'copied' : 'renamed';
      file.previous = shortLabel(body.slice(body.indexOf(' from ') + 6), 256);
    } else if (body.startsWith('rename to ') || body.startsWith('copy to ')) {
      file.file = shortLabel(body.slice(body.indexOf(' to ') + 4), 256);
    }
  }
  if (hunk) yield hunk;
  if (file) yield file;
}

export function patchPage(text: string, hunks: boolean, options: PageOptions) {
  function* rows() {
    for (const part of patchSections(text)) {
      if (hunks !== 'context' in part) continue;
      if (
        !includesQuery(
          options.query,
          part.file,
          'context' in part ? part.context : (part.previous ?? ''),
        )
      )
        continue;
      yield { position: part.offset, value: part };
    }
  }
  return collectPage(rows(), options);
}
