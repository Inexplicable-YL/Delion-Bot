import { z } from 'zod';
import type { HookInput } from './events';
import type { JsonValue } from '@earendil-works/pi-ai';

const path = z.string().min(1);
const pagination = {
  limited: z.boolean().optional(),
  next: z.object({ offset: z.int().nonnegative() }).optional(),
  skippedFiles: z.int().optional(),
};
const directory = z.object({ directory: path, names: z.array(z.string()) });
const lookup = z.union([
  z.object({ ...pagination, matches: z.array(path) }),
  z.object({ ...pagination, view: z.literal('tree'), directories: z.array(directory) }),
  z.object({ ...pagination, entries: z.array(z.string()) }),
]);
const line = z.object({ line: z.int(), text: z.string() });
const hit = line.extend({ path, context: z.array(line).optional() });
const region = z.object({ start: z.int(), lines: z.array(z.string()), hits: z.array(z.int()) });
const grep = z.union([
  z.object({ ...pagination, matches: z.array(hit) }),
  z.object({
    ...pagination,
    view: z.literal('files'),
    files: z.array(z.object({ path, count: z.int() })),
  }),
  z.object({
    ...pagination,
    view: z.literal('regions'),
    files: z.array(z.object({ path, regions: z.array(region) })),
  }),
]);
const globInput = z.strictObject({ path: path.optional(), pattern: z.string() });
const grepInput = globInput.extend({
  glob: z.string().optional(),
  output_mode: z.enum(['content', 'files_with_matches']).optional(),
  context: z.number().int().min(0).max(8).optional(),
  head_limit: z.number().int().min(1).max(200).optional(),
  offset: z.int().nonnegative().optional(),
});

export function searchProjection(name: 'find' | 'grep', original: Record<string, unknown>) {
  const { pattern, path: directory, limit, offset, view, glob, context, ...rest } = original;
  const common = { pattern, ...(directory !== undefined && { path: directory }) };
  if (name === 'find')
    return {
      name: 'Glob',
      input: common,
      restore(value: Record<string, JsonValue>) {
        const parsed = globInput.parse(value);
        const { path: _path, ...unchanged } = original;
        return { ...unchanged, ...parsed };
      },
    };
  return {
    name: 'Grep',
    input: {
      ...common,
      output_mode: view === 'files' ? 'files_with_matches' : 'content',
      ...(glob !== undefined && { glob }),
      ...(context !== undefined && { context }),
      ...(limit !== undefined && { head_limit: limit }),
      ...(offset !== undefined && { offset }),
    },
    restore(value: Record<string, JsonValue>) {
      const { output_mode, head_limit, ...fields } = grepInput.parse(value);
      const next =
        output_mode === 'files_with_matches'
          ? 'files'
          : view === 'regions' || fields.context !== undefined
            ? 'regions'
            : undefined;
      return {
        ...rest,
        ...fields,
        ...(head_limit !== undefined && { limit: head_limit }),
        ...(next && { view: next }),
      };
    },
  };
}

function commonMetadata(input: HookInput, result: z.output<typeof lookup> | z.output<typeof grep>) {
  return {
    durationMs: input.tool_duration_ms ?? 0,
    truncated: result.limited === true || result.next !== undefined,
    ...(result.next && { nextOffset: result.next.offset }),
    ...(result.skippedFiles && { skippedFiles: result.skippedFiles }),
  };
}

function fileList(input: HookInput, raw: unknown) {
  const result = lookup.safeParse(raw);
  if (!result.success) return;
  const page = result.data;
  const filenames =
    'matches' in page
      ? page.matches
      : 'entries' in page
        ? page.entries
        : page.directories.flatMap(({ directory, names }) =>
            names.map((name) => directory + '/' + name),
          );
  return { ...commonMetadata(input, page), filenames, numFiles: filenames.length };
}

interface MatchLine {
  path: string;
  number: number;
  text: string;
  match: boolean;
}
function flattenRegions(files: { path: string; regions: z.output<typeof region>[] }[]) {
  const rows: MatchLine[] = [];
  for (const { path, regions } of files) {
    for (const group of regions) {
      const hits = new Set(group.hits);
      for (const [index, text] of group.lines.entries()) {
        const number = group.start + index;
        rows.push({ path, number, text, match: hits.has(number) });
      }
    }
  }
  return rows;
}

function flattenHits(matches: z.output<typeof hit>[]) {
  const grouped = new Map<string, Map<number, MatchLine>>();
  for (const match of matches) {
    const rows = grouped.get(match.path) ?? new Map<number, MatchLine>();
    for (const extra of match.context ?? []) {
      if (!rows.has(extra.line))
        rows.set(extra.line, {
          path: match.path,
          number: extra.line,
          text: extra.text,
          match: false,
        });
    }
    rows.set(match.line, { path: match.path, number: match.line, text: match.text, match: true });
    grouped.set(match.path, rows);
  }
  return [...grouped.values()].flatMap((rows) =>
    [...rows.values()].sort((a, b) => a.number - b.number),
  );
}

function grepResult(input: HookInput, raw: unknown) {
  const result = grep.safeParse(raw);
  if (!result.success) return;
  const page = result.data;
  const metadata = commonMetadata(input, page);
  if ('files' in page && page.view === 'files')
    return {
      ...metadata,
      mode: 'files_with_matches',
      numFiles: page.files.length,
      filenames: page.files.map((file) => file.path),
      numMatches: page.files.reduce((count, file) => count + file.count, 0),
    };
  const rows = 'matches' in page ? flattenHits(page.matches) : flattenRegions(page.files);
  const filenames = [...new Set(rows.map((item) => item.path))];
  return {
    ...metadata,
    mode: 'content',
    numFiles: filenames.length,
    filenames,
    numLines: rows.length,
    numMatches: rows.filter((item) => item.match).length,
    content: rows
      .map(({ path, number, text, match }) => [path, number, text].join(match ? ':' : '-'))
      .join('\n'),
  };
}

export function searchResult(input: HookInput, text: string) {
  let raw: unknown = input.tool_structured_response;
  if (raw === undefined) {
    try {
      raw = JSON.parse(text);
    } catch {
      return text;
    }
  }
  const parsed = input.tool_name === 'grep' ? grepResult(input, raw) : fileList(input, raw);
  return parsed ?? text;
}
