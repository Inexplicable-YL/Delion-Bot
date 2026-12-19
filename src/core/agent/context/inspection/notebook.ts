import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { excerpt, shortLabel } from '../text-navigation';
import { collectPage, includesQuery, type PageOptions } from './page';

const lines = z
  .union([z.string(), z.array(z.string())])
  .transform((value) => (typeof value === 'string' ? value : value.join('')));
const notebookOutput = z.object({
  output_type: z.string(),
  name: z.string().optional(),
  text: lines.optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  ename: z.string().optional(),
  evalue: z.string().optional(),
  traceback: z.array(z.string()).optional(),
});
const cell = z.object({
  cell_type: z.string(),
  id: z.string().optional(),
  execution_count: z.number().nullable().optional(),
  source: lines,
  outputs: z.array(notebookOutput).optional(),
  attachments: z.record(z.string(), z.unknown()).optional(),
  metadata: z
    .object({
      tags: z.array(z.string()).optional(),
      language: z.string().optional(),
    })
    .optional(),
});
const notebook = z.object({
  nbformat: z.number().optional(),
  metadata: z
    .object({
      kernelspec: z
        .object({
          language: z.string().optional(),
          display_name: z.string().optional(),
        })
        .optional(),
      language_info: z.object({ name: z.string().optional() }).optional(),
    })
    .optional(),
  cells: z.array(cell),
});

type Cell = z.infer<typeof cell>;
type Output = z.infer<typeof notebookOutput>;

function readNotebook(text: string) {
  try {
    return notebook.parse(JSON.parse(text));
  } catch {
    throw new Error(
      'Expected a complete Jupyter notebook with a cells array. Read raw text for other formats.',
    );
  }
}

function outputText(output: Output) {
  if (output.output_type === 'error') {
    const trace = output.traceback?.map((line) => stripVTControlCharacters(line)).join('\n');
    return [output.ename, output.evalue, trace].filter(Boolean).join('\n');
  }
  if (output.text !== undefined) return stripVTControlCharacters(output.text);
  for (const mime of ['text/plain', 'text/markdown', 'text/csv']) {
    const parsed = lines.safeParse(output.data?.[mime]);
    if (parsed.success) return parsed.data;
  }
  return '';
}

function outputMedia(output: Output) {
  return Object.keys(output.data ?? {}).filter(
    (name) => !['text/plain', 'text/markdown', 'text/csv'].includes(name),
  );
}

function cellSummary(cell: Cell, index: number) {
  const title = cell.source.split('\n', 1)[0]?.trim() ?? '';
  const outputs = cell.outputs ?? [];
  const errors = outputs.filter((out) => out.output_type === 'error');
  const media = outputs.flatMap(outputMedia);
  const tags = cell.metadata?.tags;
  const attachments = Object.keys(cell.attachments ?? {}).length;
  return {
    cell: index,
    kind: cell.cell_type,
    ...(cell.id && { id: shortLabel(cell.id, 80) }),
    title: shortLabel(title, 256),
    sourceLength: cell.source.length,
    lines: cell.source ? cell.source.split('\n').length : 0,
    ...(cell.execution_count !== undefined && { execution: cell.execution_count }),
    ...(tags?.length && { tags: tags.slice(0, 4).map((tag) => shortLabel(tag, 48)) }),
    ...(outputs.length && { outputs: outputs.length }),
    ...(errors.length && {
      errors: errors.length,
      firstError: outputs.indexOf(errors[0]!),
      error: shortLabel(errors[0]!.ename ?? '', 80),
    }),
    ...(attachments && { attachments }),
    ...(media.length && { mediaOmitted: media.length }),
  };
}

function cellsPage(cells: Cell[], options: PageOptions) {
  function* summaries() {
    for (let index = options.offset; index < cells.length; index++) {
      const cell = cells[index]!;
      if (
        options.query &&
        !includesQuery(
          options.query,
          cell.source,
          cell.cell_type,
          cell.id ?? '',
          ...(cell.metadata?.tags?.slice(0, 100) ?? []),
        ) &&
        !cell.outputs?.some((output) => includesQuery(options.query, outputText(output)))
      )
        continue;
      yield { position: index, value: cellSummary(cell, index) };
    }
  }
  return collectPage(summaries(), options);
}

function outputsPage(cell: Cell, options: PageOptions) {
  const outputs = cell.outputs ?? [];
  function* rows() {
    for (let index = options.offset; index < outputs.length; index++) {
      const output = outputs[index]!;
      const text = outputText(output);
      if (!includesQuery(options.query, text, output.name ?? '', output.output_type)) continue;
      const omitted = outputMedia(output);
      yield {
        position: index,
        value: {
          output: index,
          kind: output.output_type,
          ...(output.name && { name: shortLabel(output.name, 64) }),
          length: text.length,
          preview: shortLabel(text, 320),
          ...(omitted.length && {
            omitted: omitted.slice(0, 4).map((type) => shortLabel(type, 64)),
          }),
        },
      };
    }
  }
  return { outputs: outputs.length, ...collectPage(rows(), options) };
}

export function notebookPage(
  text: string,
  view: 'cells' | 'cell' | 'outputs' | 'output',
  selected: number | undefined,
  output: number | undefined,
  options: PageOptions,
) {
  const { cells, nbformat, metadata } = readNotebook(text);
  const language = metadata?.language_info?.name ?? metadata?.kernelspec?.language;
  if (view === 'cells') {
    return {
      nbformat,
      ...(language && { language: shortLabel(language, 96) }),
      total: cells.length,
      ...cellsPage(cells, { ...options, budget: options.budget - 160 }),
    };
  }
  if (selected === undefined || !cells[selected])
    throw new Error('Select a zero-based cell from cells.');
  const cell = cells[selected];
  if (view === 'outputs') return { cell: selected, ...outputsPage(cell, options) };
  if (view === 'output') {
    const target = output === undefined ? undefined : cell.outputs?.[output];
    if (!target) throw new Error('Select a zero-based output from outputs.');
    const body = outputText(target);
    return {
      cell: selected,
      output,
      kind: target.output_type,
      length: body.length,
      mediaOmitted: outputMedia(target).length,
      ...excerpt(body, options.offset, body.length, options.budget - 192),
    };
  }
  return {
    cell: selected,
    kind: cell.cell_type,
    length: cell.source.length,
    outputs: cell.outputs?.length ?? 0,
    ...excerpt(cell.source, options.offset, cell.source.length, options.budget - 160),
  };
}
