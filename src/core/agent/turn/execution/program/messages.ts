import { programLimits } from './budget';
import type { ChildRequest } from './scheduler';
import type { SavedValues } from '../../../../capabilities/catalog/stored';
interface Pending {
  pending: number[];
  unsent: { requestId: number; name: string }[];
}
export type WorkerMessage =
  | { calls: ChildRequest[] }
  | {
      text: string;
      isError: boolean;
      saved?: SavedValues;
      reads?: string[] | 'all';
      unawaited?: Pending;
    };
export class ProgramProtocolError extends Error {
  constructor(
    readonly issue:
      'frame' | 'batch' | 'identity' | 'binding' | 'arguments' | 'result' | 'storage' | 'pending',
  ) {
    super('Invalid program worker ' + issue + '. Check started tool effects before retrying.');
    this.name = 'ProgramProtocolError';
  }
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function identifier(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new ProgramProtocolError('identity');
  return value;
}
function storage(value: unknown): SavedValues {
  if (!(value instanceof Map) || value.size > programLimits.maxKeys)
    throw new ProgramProtocolError('storage');
  const result: SavedValues = new Map();
  let size = 0;
  for (const [name, entry] of value) {
    if (
      typeof name !== 'string' ||
      !name ||
      name.length > programLimits.keyLength ||
      !record(entry) ||
      typeof entry.json !== 'string' ||
      typeof entry.description !== 'string' ||
      entry.description.length > programLimits.descriptionLength
    )
      throw new ProgramProtocolError('storage');
    const { json, description } = entry;
    size += Buffer.byteLength(name) + Buffer.byteLength(json) + Buffer.byteLength(description);
    if (size > programLimits.maxBytes) throw new ProgramProtocolError('storage');
    try {
      JSON.parse(json);
    } catch {
      throw new ProgramProtocolError('storage');
    }
    result.set(name, { json, description });
  }
  return result;
}
export class ProgramMessages {
  private closed = false;
  private highest = 0;
  private readonly available: Set<string>;
  constructor(
    names: readonly string[],
    private readonly limit: number,
  ) {
    this.available = new Set(names);
  }
  private binding(value: unknown) {
    if (typeof value !== 'string' || !this.available.has(value))
      throw new ProgramProtocolError('binding');
    return value;
  }
  private calls(input: unknown) {
    if (!Array.isArray(input) || !input.length || input.length > this.limit)
      throw new ProgramProtocolError('batch');
    let highest = this.highest;
    let bytes = 0;
    const calls: ChildRequest[] = [];
    for (const item of input) {
      if (!record(item)) throw new ProgramProtocolError('batch');
      const requestId = identifier(item.requestId);
      if (requestId <= highest || requestId > this.limit)
        throw new ProgramProtocolError('identity');
      highest = requestId;
      const name = this.binding(item.name);
      const args = item.args;
      if (typeof args !== 'string' || args.length > programLimits.argumentBytes)
        throw new ProgramProtocolError('arguments');
      const length = Buffer.byteLength(args);
      if (length > programLimits.argumentBytes) throw new ProgramProtocolError('arguments');
      bytes += length;
      if (bytes > programLimits.outstandingBytes) throw new ProgramProtocolError('arguments');
      calls.push({ requestId, name, args });
    }
    this.highest = highest;
    return { calls };
  }
  private unfinished(value: unknown, submitted: (id: number) => boolean): Pending {
    if (
      !record(value) ||
      !Array.isArray(value.pending) ||
      !Array.isArray(value.unsent) ||
      !value.pending.length ||
      value.pending.length > this.limit ||
      value.unsent.length > value.pending.length
    )
      throw new ProgramProtocolError('pending');
    const pending = value.pending.map(identifier);
    const expected = new Set(pending);
    if (expected.size !== pending.length || pending.some((id) => id > this.limit))
      throw new ProgramProtocolError('pending');
    const unsent = value.unsent.map((item: unknown) => {
      if (!record(item)) throw new ProgramProtocolError('pending');
      const requestId = identifier(item.requestId);
      if (!expected.delete(requestId) || submitted(requestId) || requestId <= this.highest)
        throw new ProgramProtocolError('pending');
      return { requestId, name: this.binding(item.name) };
    });
    for (const id of expected) if (!submitted(id)) throw new ProgramProtocolError('pending');
    return { pending, unsent };
  }
  decode(value: unknown, submitted: (id: number) => boolean): WorkerMessage {
    if (this.closed || !record(value)) throw new ProgramProtocolError('frame');
    if ('calls' in value) {
      if (
        'text' in value ||
        'isError' in value ||
        'saved' in value ||
        'unawaited' in value ||
        'reads' in value
      )
        throw new ProgramProtocolError('frame');
      return this.calls(value.calls);
    }
    if (typeof value.text !== 'string' || typeof value.isError !== 'boolean')
      throw new ProgramProtocolError('result');
    const { text, isError } = value;
    if ((!isError && value.unawaited !== undefined) || (isError && value.saved !== undefined))
      throw new ProgramProtocolError('result');
    const unawaited =
      value.unawaited !== undefined ? this.unfinished(value.unawaited, submitted) : undefined;
    const saved = value.saved !== undefined ? storage(value.saved) : undefined;
    const reads: unknown = value.reads;
    if (
      reads !== undefined &&
      (!saved ||
        (reads !== 'all' &&
          (!Array.isArray(reads) ||
            reads.length > programLimits.maxKeys ||
            reads.some(
              (key) => typeof key !== 'string' || !key || key.length > programLimits.keyLength,
            ))))
    )
      throw new ProgramProtocolError('storage');
    this.closed = true;
    return { text, isError, saved, reads, unawaited };
  }
}
