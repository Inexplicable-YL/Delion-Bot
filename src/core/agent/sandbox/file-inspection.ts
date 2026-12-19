import { createHash } from 'node:crypto';
import type { JsonValue } from '@earendil-works/pi-ai';
import { inspectText, inspectionParameters, type Inspection } from '../context/inspection/views';
import { encodedSize } from '../context/text-navigation';
import { isTextContent } from '../../protocol/files';

export type FileInspection = Inspection & { revision?: string };

export const fileInspectionParameters = {
  type: 'object',
  description:
    'Read a focused view of a complete UTF-8 file up to 5 MiB instead of a raw page. Repeat inspect with returned revision and nextOffset as inspect.offset. Code structure and diagnostics are heuristic.',
  properties: {
    ...inspectionParameters,
    offset: { type: 'integer', minimum: 0 },
    query: { type: 'string', minLength: 1, maxLength: 500 },
    revision: { type: 'string' },
  },
  required: ['view'],
};

export function inspectFile(path: string, bytes: Buffer, request: FileInspection, window: number) {
  if (!isTextContent(bytes, false)) throw new Error('Inspection requires UTF-8 text.');
  const revision = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  if (request.revision !== undefined && request.revision !== revision)
    throw new Error(
      'File changed since the previous inspection. Repeat without revision or offset.',
    );
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const header = { view: request.view, revision, length: text.length };
  const budget = Math.max(2048, Math.min(16384, Math.floor(window / 2)));
  const page = inspectText(text, request, budget - encodedSize(header) - 64, path);
  const output = JSON.stringify({ ...header, ...page });
  if (Buffer.byteLength(output) > budget)
    throw new Error(
      'File inspection exceeds the model budget. Select fewer fields or a smaller range.',
    );
  const next =
    'nextOffset' in page && typeof page.nextOffset === 'number'
      ? { inspect: { ...request, revision, offset: page.nextOffset } }
      : null;
  return {
    content: [{ type: 'text' as const, text: output }],
    details: next ? { truncated: true, next } : undefined,
    structuredContent: { output, truncated: !!next, next } as JsonValue,
  };
}
