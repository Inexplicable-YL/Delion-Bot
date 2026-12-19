import type { ScopedFileResponse } from '../../remote/helper';
import { posix } from 'node:path';

type Match = NonNullable<ScopedFileResponse['matches']>[number];
type SearchAction = 'find' | 'grep' | 'ls';

export interface SearchOptions {
  offset?: number;
  limit?: number;
  glob?: string;
  context?: number;
  maxDepth?: number;
  filesOnly?: boolean;
  skipHidden?: boolean;
  view?: 'files' | 'regions' | 'tree';
}

export const searchFilters = {
  maxDepth: {
    type: 'integer',
    minimum: 1,
    description: 'Limit traversal depth. Use 1 for immediate children.',
  },
  skipHidden: { type: 'boolean' },
};

export const grepOptions = {
  ...searchFilters,
  glob: { type: 'string', minLength: 1, description: 'Filter by filename glob, e.g. *.ts.' },
  view: {
    type: 'string',
    enum: ['files', 'regions'],
    description:
      'Group by path with page counts, or merge adjacent matching lines with context. Counts apply to this page only.',
  },
  context: {
    type: 'integer',
    minimum: 0,
    maximum: 8,
    description: 'Include surrounding lines. Implies regions.',
  },
};

export const findOptions = {
  ...searchFilters,
  filesOnly: { type: 'boolean' },
  view: {
    type: 'string',
    enum: ['tree'],
    description: 'Group paths under common directories on this page.',
  },
};

export function directReadLimit(window: number | undefined) {
  return window ? Math.min(200_000, Math.max(4096, Math.floor(window / 2))) : 200_000;
}

export function searchRequest(action: SearchAction, params: SearchOptions & { pattern?: string }) {
  const { pattern, limit, offset, glob, context, skipHidden, filesOnly, maxDepth } = params;
  return {
    action,
    pattern,
    ...(limit !== undefined && { limit }),
    ...(offset !== undefined && { offset }),
    ...(action !== 'ls' && { skipHidden, maxDepth }),
    ...(action === 'find' && { filesOnly }),
    ...(action === 'grep' && { glob, ...(params.view !== 'files' && context && { context }) }),
  };
}

function groupFiles(matches: readonly Match[], offset: number) {
  const files = new Map<
    string,
    { path: string; count: number; offset: number; firstLine: number; lastLine: number }
  >();
  for (const [index, match] of matches.entries()) {
    const previous = files.get(match.path);
    if (previous) {
      previous.count++;
      previous.lastLine = match.line;
    } else {
      files.set(match.path, {
        path: match.path,
        count: 1,
        offset: offset + index,
        firstLine: match.line,
        lastLine: match.line,
      });
    }
  }
  return [...files.values()];
}

interface Region {
  start: number;
  end: number;
  lines: string[];
  hits: number[];
}

function groupedRegions(matches: readonly Match[], offset: number) {
  const files = new Map<
    string,
    { offset: number; hits: Set<number>; lines: Map<number, string> }
  >();
  for (const [index, match] of matches.entries()) {
    let file = files.get(match.path);
    if (!file) {
      file = { offset: offset + index, hits: new Set(), lines: new Map() };
      files.set(match.path, file);
    }
    file.hits.add(match.line);
    file.lines.set(match.line, match.text);
    for (const line of match.context ?? []) file.lines.set(line.line, line.text);
  }
  const groups = [];
  for (const [path, file] of files) {
    const regions: Region[] = [];
    for (const [line, text] of [...file.lines].sort(([a], [b]) => a - b)) {
      let region = regions.at(-1);
      if (!region || region.end + 1 !== line) {
        region = { start: line, end: line, hits: [], lines: [] };
        regions.push(region);
      }
      region.end = line;
      region.lines.push(text);
      if (file.hits.has(line)) region.hits.push(line);
    }
    groups.push({ path, offset: file.offset, regions });
  }
  return groups;
}

function directoryGroups(entries: readonly string[], prefix: string) {
  const directories = new Map<string, string[]>();
  for (const entry of entries) {
    const directory = posix.dirname(entry);
    let children = directories.get(directory);
    if (!children) {
      children = [];
      directories.set(directory, children);
    }
    children.push(posix.basename(entry));
  }
  return [...directories].map(([directory, names]) => ({
    directory: directory === '.' ? prefix : prefix + '/' + directory,
    names,
  }));
}

function pageMetadata(result: ScopedFileResponse, offset: number, count: number, total: number) {
  const nextOffset = count < total ? offset + count : result.nextOffset;
  return {
    limited: Boolean(result.limited || count < total),
    ...(nextOffset !== undefined && { next: { offset: nextOffset } }),
    ...(result.skippedFiles && { skippedFiles: result.skippedFiles }),
  };
}

function fitPrefix(total: number, budget: number, render: (count: number) => object) {
  const full = JSON.stringify(render(total));
  if (!total || Buffer.byteLength(full) <= budget) return full;
  let low = 1;
  let high = total - 1;
  let best: string | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const text = JSON.stringify(render(middle));
    if (Buffer.byteLength(text) <= budget) {
      best = text;
      low = middle + 1;
    } else high = middle - 1;
  }
  return best;
}

function oneRegion(match: Match, context: number) {
  const lines = match.context?.filter((row) => Math.abs(row.line - match.line) <= context);
  return { ...match, context: lines };
}

export function renderSearchPage(
  action: SearchAction,
  result: ScopedFileResponse,
  prefix: string,
  options: SearchOptions,
  window?: number,
) {
  const { offset = 0, view } = options;
  const budget = window ? Math.min(65536, Math.max(4096, Math.floor(window / 2))) : Infinity;
  if (action === 'grep') {
    const matches = (result.matches ?? []).map((match) => ({
      ...match,
      path: prefix + '/' + match.path,
    }));
    const mode = view ?? (options.context ? 'regions' : undefined);
    const render = (count: number, context?: number) => {
      const selected =
        context === undefined ? matches.slice(0, count) : [oneRegion(matches[0]!, context)];
      const page = pageMetadata(result, offset, count, matches.length);
      if (mode === 'files')
        return { view: mode, count, files: groupFiles(selected, offset), ...page };
      if (mode === 'regions')
        return {
          view: mode,
          count,
          files: groupedRegions(selected, offset),
          ...(context !== undefined && { contextLimited: true }),
          ...page,
        };
      return { matches: selected, ...page };
    };
    const page = fitPrefix(matches.length, budget, render);
    if (page) return page;
    if (mode === 'regions' && options.context) {
      for (let context = options.context - 1; context >= 0; context--) {
        const text = JSON.stringify(render(1, context));
        if (Buffer.byteLength(text) <= budget || !context) return text;
      }
    }
    return JSON.stringify(render(1));
  }
  const entries = result.entries ?? [];
  const render = (count: number) => {
    const selected = entries.slice(0, count);
    const page = pageMetadata(result, offset, count, entries.length);
    if (action === 'ls') return { entries: selected, ...page };
    if (view === 'tree')
      return { view, count, directories: directoryGroups(selected, prefix), ...page };
    return { matches: selected.map((entry) => prefix + '/' + entry), ...page };
  };
  return fitPrefix(entries.length, budget, render) ?? JSON.stringify(render(1));
}
