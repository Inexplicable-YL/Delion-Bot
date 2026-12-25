import { createHash } from 'node:crypto';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
interface Model {
  provider: string;
  api?: string;
  id: string;
  baseUrl?: string;
  contextWindow: number;
  maxTokens?: number;
}
export function modelStamp(model: Model | undefined) {
  if (!model) return '';
  return JSON.stringify([
    model.provider,
    model.api,
    model.id,
    model.baseUrl,
    model.contextWindow,
    model.maxTokens,
  ]);
}
function digestSequence(values: readonly unknown[]) {
  const hash = createHash('sha256');
  for (const value of values) {
    const part = JSON.stringify(value);
    if (part === undefined) throw Error('Unsupported compaction record');
    hash.update(String(Buffer.byteLength(part)));
    hash.update(':');
    hash.update(part);
  }
  return hash.digest('hex');
}
export function messageStamp(messages: readonly AgentMessage[]) {
  return digestSequence(messages);
}
export function branchStamp(branch: readonly SessionEntry[]) {
  return digestSequence(
    branch.map((entry) => {
      switch (entry.type) {
        case 'message':
          return [entry.id, entry.parentId, entry.type, entry.message];
        case 'compaction':
          return [
            entry.id,
            entry.parentId,
            entry.type,
            entry.firstKeptEntryId,
            entry.summary,
            entry.details,
          ];
        case 'branch_summary':
          return [entry.id, entry.parentId, entry.type, entry.summary];
        case 'context_edit':
          return entry;
        default:
          return [entry.id, entry.parentId, entry.type];
      }
    }),
  );
}
interface Input {
  branch: readonly SessionEntry[];
  readBranch: () => readonly SessionEntry[];
  model: () => Model | undefined;
  signal: AbortSignal;
}
export type SourceChange = 'branch' | 'model' | 'content' | 'superseded' | 'aborted' | 'boundary';
export class CompactionSource {
  private readonly model: string;
  private readonly head: string | undefined;
  private readonly length: number;
  private readonly digest: string;
  private readonly ids = new Set<string>();
  private readonly duplicates = new Set<string>();
  private readonly controller = new AbortController();
  readonly signal: AbortSignal;
  constructor(private readonly input: Input) {
    this.model = modelStamp(input.model());
    this.head = input.branch.at(-1)?.id;
    this.length = input.branch.length;
    this.digest = branchStamp(input.branch);
    this.signal = AbortSignal.any([this.controller.signal, input.signal]);
    for (const { id } of input.branch) {
      if (this.ids.has(id)) this.duplicates.add(id);
      this.ids.add(id);
    }
  }
  changed(boundary?: string, deep = false): SourceChange | undefined {
    if (this.controller.signal.aborted) return 'superseded';
    if (this.input.signal.aborted) return 'aborted';
    if (this.model !== modelStamp(this.input.model())) return 'model';
    if (
      boundary !== undefined &&
      (!boundary || !this.ids.has(boundary) || this.duplicates.has(boundary))
    )
      return 'boundary';
    const branch = this.input.readBranch();
    if (branch.length !== this.length || branch.at(-1)?.id !== this.head) return 'branch';
    if (deep && this.digest !== branchStamp(branch)) return 'content';
  }
  cancel() {
    this.controller.abort(new Error('Compaction source superseded'));
  }
  valid(boundary?: string) {
    return !this.changed(boundary, true);
  }
}
export class CompactionSources {
  private pending?: CompactionSource;
  begin(input: Input) {
    const previous = this.pending;
    const current = new CompactionSource(input);
    this.pending = current;
    previous?.cancel();
    return current;
  }
  end(source: CompactionSource) {
    if (this.pending === source) this.pending = undefined;
  }
  clear() {
    const source = this.pending;
    this.pending = undefined;
    source?.cancel();
  }
}
