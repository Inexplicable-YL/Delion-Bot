import { types } from 'node:util';
export type Shape = 'messages' | 'chat' | 'responses' | 'generative' | 'unknown';
export type WireObject = Record<string, unknown>;
export function data(value: unknown): value is WireObject {
  if (value === null || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
export function field(record: unknown, key: string): unknown {
  if (!data(record)) return;
  const property = Object.getOwnPropertyDescriptor(record, key);
  if (property && 'value' in property) return property.value;
}
export function list(record: unknown, key: string): readonly unknown[] | undefined {
  const value = field(record, key);
  if (
    !Array.isArray(value) ||
    types.isProxy(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  )
    return;
  return value;
}
export function at(values: readonly unknown[], index: number): unknown {
  const property = Object.getOwnPropertyDescriptor(values, index);
  if (property && 'value' in property) return property.value;
}
export function text(record: unknown, key: string) {
  const value = field(record, key);
  if (typeof value === 'string' && value.length <= 2048) return value;
}
export function shapeOf(payload: unknown, api: string): Shape {
  if (list(payload, 'input')) return 'responses';
  if (list(payload, 'contents')) return 'generative';
  if (!list(payload, 'messages')) return 'unknown';
  if (api === 'anthropic-messages') return 'messages';
  if (api === 'openai-completions' || api === 'azure-openai-completions') return 'chat';
  return 'unknown';
}
export type PartKind = 'invoke' | 'result' | 'boundary' | 'other';
export interface Part {
  kind: PartKind;
  row: number;
  index: number;
  id?: string;
  name?: string;
  failed?: boolean;
}
export interface Inspection {
  shape: Shape;
  rows: number;
  blocks: number;
  limit: boolean;
  calls: number;
  results: number;
  errors: number;
  duplicates: number;
  orphans: number;
  unresolved: number;
  mismatches: number;
  missingIds: number;
  reordered: number;
  interrupted: number;
  peakParallel: number;
  parallel: number;
}
export function initial(shape: Shape): Inspection {
  return {
    shape,
    rows: 0,
    blocks: 0,
    limit: false,
    calls: 0,
    results: 0,
    errors: 0,
    duplicates: 0,
    orphans: 0,
    unresolved: 0,
    mismatches: 0,
    missingIds: 0,
    reordered: 0,
    interrupted: 0,
    peakParallel: 0,
    parallel: 0,
  };
}
export class ScanBudget {
  constructor(
    readonly report: Inspection,
    private readonly maxRows = 16384,
    private readonly maxBlocks = 65536,
  ) {}
  acceptRows(count: number) {
    if (count > this.maxRows) {
      this.report.limit = true;
      return false;
    }
    this.report.rows = count;
    return true;
  }
  acceptBlocks(count: number) {
    if (count > this.maxBlocks - this.report.blocks) {
      this.report.limit = true;
      return false;
    }
    this.report.blocks += count;
    return true;
  }
}
