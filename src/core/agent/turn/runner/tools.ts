import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import { Redactor, errorCode as redactErrorCode } from '../../../data/diagnostics/redact';
import { Activity, Distribution } from './activity';

type Start = Extract<AgentSessionEvent, { type: 'tool_execution_start' }>;
type End = Extract<AgentSessionEvent, { type: 'tool_execution_end' }>;
type Update = Extract<AgentSessionEvent, { type: 'tool_execution_update' }>;
type Category = 'program' | 'connector' | 'command' | 'read' | 'edit' | 'control' | 'other';
type Disposition = 'completed' | 'failed' | 'interrupted' | 'denied' | 'skipped';

export interface ToolErrorExcerpt {
  stage: 'tool' | 'ptc';
  code: string;
  tool: string;
  snippet: string;
}

interface SequenceEntry {
  tool: string;
  count: number;
  parallel: boolean;
  ptc: boolean;
  ok: boolean;
}

interface ToolStats {
  name: string;
  category: Category;
  calls: number;
  nested: number;
  failed: number;
  denied: number;
  durationMs: number;
  inputBytes: number;
  outputBytes: number;
}

interface Span {
  rawName: string;
  tool: string;
  category: Category;
  start: number;
  parent?: string;
  updates: number;
  parallel: boolean;
  inputBytes: number;
}

const latencyBuckets = [
  1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 5000, 10000, 30000, 60000, 120000, 300000,
];

const allowlistedTools = new Set([
  'read',
  'write',
  'edit',
  'bash',
  'command',
  'grep',
  'find',
  'ls',
  'run_code',
  'save_run_code_script',
  'web_search',
  'web_fetch',
  'ask_user',
  'exit_plan_mode',
  'tool_search',
  'session_read',
  'session_search',
  'recall_output',
  'todo',
  'subagent',
  'task',
  'site_deploy',
  'read_document',
  'memory',
]);

const maxSequenceEntries = 64;
const maxErrorExcerpts = 4;
const strictRedactor = new Redactor({ strict: true, limits: { text: 1024 } });

export function normalizeToolName(name: string): string {
  if (name.startsWith('mcp_')) return 'mcp';
  if (allowlistedTools.has(name)) return name;
  return 'other';
}

function category(name: string): Category {
  if (name.startsWith('mcp_')) return 'connector';
  switch (name) {
    case 'run_code':
    case 'save_run_code_script':
      return 'program';
    case 'command':
    case 'bash':
      return 'command';
    case 'read':
    case 'find':
    case 'grep':
    case 'ls':
    case 'session_read':
    case 'session_search':
      return 'read';
    case 'write':
    case 'edit':
      return 'edit';
    case 'ask_user':
    case 'exit_plan_mode':
    case 'tool_search':
      return 'control';
    default:
      return 'other';
  }
}

function record(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

const maxBytesDepth = 16;
const maxBytesNodes = 4096;
const maxRawErrorChars = 4096;
const maxEditItems = 256;

function estimateBytes(input: unknown): number {
  let visited = 0;
  const seen = new WeakSet<object>();
  function walk(value: unknown, depth: number): number {
    if (value === undefined || value === null) return 0;
    if (typeof value === 'string') return Buffer.byteLength(value);
    if (typeof value === 'number') return 8;
    if (typeof value === 'boolean') return 5;
    if (typeof value !== 'object') return 0;
    if (depth >= maxBytesDepth || visited >= maxBytesNodes) return 0;
    if (Buffer.isBuffer(value)) return value.byteLength;
    if (value instanceof ArrayBuffer) return value.byteLength;
    if (ArrayBuffer.isView(value)) return value.byteLength;
    if (seen.has(value)) return 0;
    seen.add(value);
    visited++;
    if (Array.isArray(value)) {
      let total = 2;
      const limit = Math.min(value.length, maxBytesNodes - visited);
      for (let i = 0; i < limit; i++) {
        if (visited >= maxBytesNodes) break;
        total += walk(value[i], depth + 1) + 1;
      }
      return total;
    }
    let total = 2;
    const keys = Object.keys(value);
    const obj = value as Record<string, unknown>;
    for (const key of keys) {
      if (visited >= maxBytesNodes) break;
      visited++;
      total += Buffer.byteLength(key) + 4 + walk(obj[key], depth + 1);
    }
    return total;
  }
  return walk(input, 0);
}

function countLines(text: string): number {
  if (!text.length) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines;
}

function errorCodeFromResult(result: unknown): string {
  if (record(result) && record(result.details)) {
    const direct = result.details.errorCode;
    if (typeof direct === 'string' && /^[A-Z0-9_:-]{1,64}$/.test(direct)) return direct;
    if (record(result.details.error) && typeof result.details.error.code === 'string') {
      const nested = result.details.error.code;
      if (/^[A-Z0-9_:-]{1,64}$/.test(nested)) return nested;
    }
  }
  if (result instanceof Error) return redactErrorCode(result);
  return 'TOOL_ERROR';
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let end = Math.min(text.length, maxBytes);
  while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > maxBytes) {
    end--;
  }
  return text.slice(0, end);
}

function extractErrorSnippet(result: unknown): string {
  if (typeof result === 'string' && result.trim()) {
    return truncateUtf8(strictRedactor.text(result.trim().slice(0, maxRawErrorChars), 1024), 1024);
  }
  if (result instanceof Error) {
    return truncateUtf8(
      strictRedactor.text((result.message || result.name).slice(0, maxRawErrorChars), 1024),
      1024,
    );
  }
  if (!record(result)) return '';
  if (Array.isArray(result.content)) {
    let raw = '';
    for (const block of result.content) {
      if (record(block) && block.type === 'text' && typeof block.text === 'string') {
        raw = raw ? `${raw}\n${block.text}` : block.text;
        if (raw.length >= maxRawErrorChars) break;
      }
    }
    const joined = raw.trim().slice(0, maxRawErrorChars);
    if (joined) return truncateUtf8(strictRedactor.text(joined, 1024), 1024);
  }
  if (record(result.details) && typeof result.details.error === 'string') {
    return truncateUtf8(
      strictRedactor.text(result.details.error.trim().slice(0, maxRawErrorChars), 1024),
      1024,
    );
  }
  if (typeof result.message === 'string' && result.message.trim()) {
    return truncateUtf8(
      strictRedactor.text(result.message.trim().slice(0, maxRawErrorChars), 1024),
      1024,
    );
  }
  return '';
}

function failure(result: unknown): Disposition | undefined {
  if (!record(result) || !record(result.details)) return;
  switch (result.details.errorCode) {
    case 'PERMISSION_CHANGED':
    case 'PERMISSION_DENIED':
    case 'SANDBOX_DENIED':
      return 'denied';
    case 'ABORTED':
    case 'CANCELLED':
    case 'TOOL_CANCELLED':
      return 'interrupted';
  }
}

function classify(event: End): Disposition {
  const reason = failure(event.result);
  if (reason) return reason;
  if (event.isError && event.durationMs === undefined) return 'skipped';
  return event.isError ? 'failed' : 'completed';
}

class Totals {
  private readonly latency = new Distribution(latencyBuckets);
  private statuses: Record<Disposition, number> = {
    completed: 0,
    failed: 0,
    interrupted: 0,
    denied: 0,
    skipped: 0,
  };
  private updates = 0;
  private nested = 0;
  private elapsed = 0;
  record(span: Span, disposition: Disposition, now: number, duration?: number) {
    const elapsed = Math.max(0, now - span.start);
    this.elapsed += elapsed;
    this.statuses[disposition]++;
    this.updates += span.updates;
    if (span.parent) this.nested++;
    if (duration !== undefined) this.latency.record(duration);
  }
  snapshot() {
    return {
      statuses: { ...this.statuses },
      updates: this.updates,
      children: this.nested,
      elapsedMs: Math.round(this.elapsed),
      executionMs: this.latency.snapshot(),
    };
  }
}

export class ToolActivity {
  private readonly parents = new Activity();
  private readonly nested = new Activity();
  private readonly totals = new Totals();
  private readonly groups = new Map<Category, Totals>();
  private readonly byTool = new Map<string, ToolStats>();
  private readonly running = new Map<string, Span>();
  private readonly sequence: SequenceEntry[] = [];
  private readonly touchedFiles = new Set<string>();
  private readonly errorExcerpts: ToolErrorExcerpt[] = [];
  private editCalls = 0;
  private editSucceeded = 0;
  private writeCalls = 0;
  private writeSucceeded = 0;
  private editInputBytes = 0;
  private editOutputBytes = 0;
  private addedLines = 0;
  private removedLines = 0;
  private totalArgBytes = 0;
  private totalResultBytes = 0;
  private ptcOutputBytes = 0;
  private orphanEnds = 0;
  private duplicateStarts = 0;
  private orphanUpdates = 0;
  private missingParents = 0;
  private renamed = 0;
  private overflow = 0;

  private trackEditArgs(rawName: string, args: unknown) {
    if (!record(args)) return;
    if (typeof args.path === 'string' && args.path.length > 0 && this.touchedFiles.size < 1024) {
      this.touchedFiles.add(args.path);
    }
    if (rawName === 'write') {
      this.writeCalls++;
      if (typeof args.content === 'string') {
        this.editOutputBytes += Buffer.byteLength(args.content);
        this.addedLines += countLines(args.content);
      }
      return;
    }
    if (rawName === 'edit') {
      this.editCalls++;
      const list = Array.isArray(args.edits) ? args.edits.slice(0, maxEditItems) : [args];
      for (const item of list) {
        if (!record(item)) continue;
        if (typeof item.oldText === 'string') {
          this.editInputBytes += Buffer.byteLength(item.oldText);
          this.removedLines += countLines(item.oldText);
        }
        if (typeof item.newText === 'string') {
          this.editOutputBytes += Buffer.byteLength(item.newText);
          this.addedLines += countLines(item.newText);
        }
      }
    }
  }

  private getToolStats(tool: string, cat: Category): ToolStats {
    const existing = this.byTool.get(tool);
    if (existing) return existing;
    const created: ToolStats = {
      name: tool,
      category: cat,
      calls: 0,
      nested: 0,
      failed: 0,
      denied: 0,
      durationMs: 0,
      inputBytes: 0,
      outputBytes: 0,
    };
    this.byTool.set(tool, created);
    return created;
  }

  private pushSequence(entry: Omit<SequenceEntry, 'count'>) {
    const last = this.sequence.at(-1);
    if (
      last &&
      last.tool === entry.tool &&
      last.parallel === entry.parallel &&
      last.ptc === entry.ptc &&
      last.ok === entry.ok
    ) {
      last.count++;
      return;
    }
    if (this.sequence.length < maxSequenceEntries) {
      this.sequence.push({ ...entry, count: 1 });
    }
  }

  start(event: Start, now: number) {
    const id = event.toolCallId;
    if (this.running.has(id)) {
      this.duplicateStarts++;
      return;
    }
    if (this.running.size >= 4096) {
      this.overflow++;
      return;
    }
    const parent = event.parentToolCallId;
    if (parent && !this.running.has(parent)) this.missingParents++;
    const tool = normalizeToolName(event.toolName);
    const cat = category(event.toolName);
    const inputBytes = estimateBytes(event.args);
    this.totalArgBytes += inputBytes;
    const isParallel = this.running.size >= 1;
    if (isParallel) {
      for (const active of this.running.values()) active.parallel = true;
    }
    if (event.toolName === 'edit' || event.toolName === 'write') {
      this.trackEditArgs(event.toolName, event.args);
    }
    this.running.set(id, {
      rawName: event.toolName,
      tool,
      category: cat,
      parent,
      start: now,
      updates: 0,
      parallel: isParallel,
      inputBytes,
    });
    if (parent) this.nested.begin(now);
    else this.parents.begin(now);
  }

  update(event: Update) {
    const span = this.running.get(event.toolCallId);
    if (span) span.updates++;
    else this.orphanUpdates++;
  }

  end(event: End, now: number) {
    const span = this.running.get(event.toolCallId);
    if (!span) {
      this.orphanEnds++;
      return;
    }
    if (category(event.toolName) !== span.category) this.renamed++;
    this.running.delete(event.toolCallId);
    const status = classify(event);
    const outputBytes = estimateBytes(event.result);
    this.totalResultBytes += outputBytes;
    if (span.rawName === 'run_code') this.ptcOutputBytes += outputBytes;
    if (!event.isError) {
      if (span.rawName === 'edit') this.editSucceeded++;
      if (span.rawName === 'write') this.writeSucceeded++;
    } else if (this.errorExcerpts.length < maxErrorExcerpts) {
      const snippet = extractErrorSnippet(event.result);
      if (snippet) {
        this.errorExcerpts.push({
          stage: span.rawName === 'run_code' || span.parent ? 'ptc' : 'tool',
          code: errorCodeFromResult(event.result),
          tool: span.tool,
          snippet,
        });
      }
    }
    this.complete(span, status, now, event.durationMs, outputBytes);
  }

  private complete(
    span: Span,
    status: Disposition,
    now: number,
    duration?: number,
    outputBytes = 0,
  ) {
    const group = this.groups.get(span.category) ?? new Totals();
    this.groups.set(span.category, group);
    group.record(span, status, now, duration);
    this.totals.record(span, status, now, duration);
    const stats = this.getToolStats(span.tool, span.category);
    stats.calls++;
    if (span.parent) stats.nested++;
    if (status === 'failed' || status === 'interrupted') stats.failed++;
    if (status === 'denied') stats.denied++;
    stats.durationMs += Math.max(0, Math.round(duration ?? now - span.start));
    stats.inputBytes += span.inputBytes;
    stats.outputBytes += outputBytes;
    this.pushSequence({
      tool: span.tool,
      parallel: span.parallel,
      ptc: span.rawName === 'run_code' || Boolean(span.parent),
      ok: status === 'completed',
    });
    if (span.parent) this.nested.end(now);
    else this.parents.end(now);
  }

  close(now: number) {
    const abandoned = this.running.size;
    for (const span of this.running.values()) this.complete(span, 'interrupted', now);
    this.running.clear();
    const filesTouched = this.touchedFiles.size;
    this.touchedFiles.clear();
    return {
      parents: this.parents.snapshot(now),
      nested: this.nested.snapshot(now),
      total: this.totals.snapshot(),
      categories: Object.fromEntries(
        [...this.groups].map(([name, group]) => [name, group.snapshot()]),
      ),
      byTool: [...this.byTool.values()],
      sequence: [...this.sequence],
      edits: {
        editCalls: this.editCalls,
        editSucceeded: this.editSucceeded,
        writeCalls: this.writeCalls,
        writeSucceeded: this.writeSucceeded,
        inputBytes: this.editInputBytes,
        outputBytes: this.editOutputBytes,
        addedLines: this.addedLines,
        removedLines: this.removedLines,
        filesTouched,
      },
      argBytes: this.totalArgBytes,
      resultBytes: this.totalResultBytes,
      ptcOutputBytes: this.ptcOutputBytes,
      errorExcerpts: [...this.errorExcerpts],
      anomalies: {
        abandoned,
        renamed: this.renamed,
        missingParents: this.missingParents,
        duplicateStarts: this.duplicateStarts,
        orphanEnds: this.orphanEnds,
        orphanUpdates: this.orphanUpdates,
        overflow: this.overflow,
      },
    };
  }
}
