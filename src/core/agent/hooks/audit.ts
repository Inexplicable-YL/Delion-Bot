import { randomUUID } from 'node:crypto';
import {
  auditEntry,
  outcomes,
  type AuditEntry,
  type HookTrace,
  type HookAuditRequest,
  type HookAuditResult,
} from '../../protocol/hook-audit';
import type { Handler, HookDecision, HookInput } from './events';
import type { MatchEvidence } from './matching';
import { readHookSetting, writeHookSetting } from './settings';
import { countDiagnostic, logEvent, reportWriteFailure } from '../../data/diagnostics/health';

const historyKey = 'agent-hook-history';
const maxEntries = 512;
const maxBytes = 1024 * 1024;

export function traceInvocation(
  event: HookInput,
  handler: Handler,
  match: MatchEvidence,
  eventId: string,
  deadline: number,
): HookTrace {
  return {
    id: randomUUID(),
    eventId,
    projectId: event.project_id,
    parentSessionId: event.parent_session_id,
    promptId: event.prompt_id,
    parentToolUseId: event.parent_tool_use_id,
    action: handler.action,
    source: 'origin' in handler ? handler.origin : 'settings',
    scope: handler.scope,
    format: handler.format ?? 'native',
    stage: 'prepare',
    deadlineMs: Math.max(0, Math.min(handler.timeout * 1000, deadline - Date.now())),
    match: match.reason,
    approvable: match.approvable && handler.allowApproval === true,
    effects: [],
    commandCount: match.command?.commands,
    matchedCommands: match.command?.matchedCommands,
    ambiguous: match.command?.ambiguous,
    originKind: event.tool_origin?.kind,
    invocation: event.tool_origin?.invocation,
    depth: event.tool_origin?.depth,
    ordinal: event.turn?.ordinal,
    sessionSource: event.turn?.source,
    truncated: false,
    suppressed: false,
  };
}

export function completeTrace(trace: HookTrace, decision: HookDecision) {
  trace.effects = outcomes.filter((key) => decision[key] !== undefined && decision[key] !== false);
  trace.suppressed = decision.suppressOutput === true;
  if (!trace.cause) trace.stage = 'complete';
}

function storedEntries(raw: string): { entries: AuditEntry[]; corrupt: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { entries: [], corrupt: 1 };
  }
  if (!Array.isArray(parsed)) return { entries: [], corrupt: 1 };
  const entries = parsed.flatMap((item) => {
    const entry = auditEntry.safeParse(item);
    return entry.success ? [entry.data] : [];
  });
  return { entries, corrupt: parsed.length - entries.length };
}

export function auditEntries(): AuditEntry[] {
  const raw = readHookSetting(historyKey);
  if (!raw) return [];
  const { entries, corrupt } = storedEntries(raw);
  if (corrupt) {
    countDiagnostic('corrupt', 'hook_history', corrupt);
    logEvent('warn', 'storage', 'corrupt-records', { data: { area: 'hook_history', corrupt } });
    saveAudit(entries);
  }
  return entries;
}

export function recordRuns(runs: AuditEntry[]) {
  if (!runs.length) return;
  saveAudit([...runs].reverse().concat(auditEntries()));
}

export function saveAudit(runs: AuditEntry[]) {
  const history: AuditEntry[] = [];
  let bytes = 2;
  for (const run of runs) {
    const size = Buffer.byteLength(JSON.stringify(run)) + 1;
    if (bytes + size > maxBytes || history.length === maxEntries) break;
    history.push(run);
    bytes += size;
  }
  countDiagnostic('truncated', 'hook_history', runs.length - history.length);
  try {
    writeHookSetting(historyKey, history);
  } catch (error) {
    reportWriteFailure('hook_history', error);
  }
}

export function hookHistory() {
  return auditEntries().slice(0, 80);
}

function selected(entry: AuditEntry, query: HookAuditRequest) {
  if (query.ruleId !== undefined && entry.ruleId !== query.ruleId) return false;
  if (query.event !== undefined && entry.event !== query.event) return false;
  if (query.status !== undefined && entry.status !== query.status) return false;
  if (query.source !== undefined && entry.origin !== query.source) return false;
  if (query.sessionId !== undefined && entry.sessionId !== query.sessionId) return false;
  if (query.turnId !== undefined && entry.turnId !== query.turnId) return false;
  if (query.toolUseId !== undefined && entry.toolUseId !== query.toolUseId) return false;
  if (query.projectId !== undefined && entry.trace?.projectId !== query.projectId) return false;
  if (query.eventId !== undefined && entry.trace?.eventId !== query.eventId) return false;
  if (query.permission && query.permission !== entry.trace?.permission?.outcome) return false;
  if (query.stage && query.stage !== entry.trace?.stage) return false;
  if (query.format && query.format !== entry.trace?.format) return false;
  if (query.truncated !== undefined && query.truncated !== entry.trace?.truncated) return false;
  if (query.effect && !entry.trace?.effects.includes(query.effect)) return false;
  if (!query.search) return true;
  const search = query.search.toLowerCase();
  return [
    entry.name,
    entry.target,
    entry.event,
    entry.status,
    entry.message,
    entry.sessionId,
    entry.turnId,
    entry.toolUseId,
    entry.trace?.cause,
    entry.trace?.source,
    entry.trace?.format,
    entry.trace?.permission?.outcome,
    entry.trace?.permission?.source,
    entry.trace?.invocation,
    entry.trace?.originKind,
    entry.trace?.sessionSource,
    entry.trace?.stage,
    ...(entry.trace?.effects ?? []),
  ].some((part) => part?.toLowerCase().includes(search));
}

function summarize(history: AuditEntry[]) {
  const result: HookAuditResult['summary'] = {
    total: history.length,
    blocked: 0,
    errors: 0,
    cancelled: 0,
    approvals: 0,
    suggestions: 0,
    protected: 0,
    superseded: 0,
    processesKilled: 0,
    truncated: 0,
    inputBytes: 0,
    outputBytes: 0,
    rewrites: 0,
    elapsed: 0,
    longest: 0,
  };
  for (const entry of history) {
    switch (entry.status) {
      case 'blocked':
        result.blocked++;
        break;
      case 'error':
      case 'timeout':
        result.errors++;
        break;
      case 'cancelled':
        result.cancelled++;
        break;
    }
    const trace = entry.trace;
    if (trace?.effects.includes('allow')) result.suggestions++;
    if (trace?.permission?.outcome === 'granted') result.approvals++;
    if (trace?.permission?.outcome === 'protected') result.protected++;
    if (trace?.permission?.outcome === 'superseded' || trace?.decisionChanged) result.superseded++;
    if (trace?.processKilled) result.processesKilled++;
    if (trace?.truncated) result.truncated++;
    result.inputBytes += trace?.inputBytes ?? 0;
    result.outputBytes += (trace?.stdoutBytes ?? 0) + (trace?.stderrBytes ?? 0);
    if (entry.trace?.effects.includes('input') || entry.trace?.effects.includes('result'))
      result.rewrites++;
    result.elapsed += entry.duration;
    result.longest = Math.max(result.longest, entry.duration);
  }
  return result;
}

function cursor(entry: AuditEntry) {
  return (
    entry.trace?.id ??
    JSON.stringify([entry.sessionId, entry.at, entry.ruleId, entry.message, entry.name])
  );
}

export function hookAudit(query: HookAuditRequest): HookAuditResult {
  const history = auditEntries().filter((entry) => selected(entry, query));
  const start = query.cursor ? history.findIndex((entry) => cursor(entry) === query.cursor) + 1 : 0;
  const end = start + (query.limit ?? 40);
  const runs = history.slice(start, end);
  const last = runs.at(-1);
  return {
    runs,
    summary: summarize(history),
    ...(last && end < history.length && { cursor: cursor(last) }),
  };
}
