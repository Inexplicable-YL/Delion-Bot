import { errorStages, toolCategories, turnSchema, type TurnTelemetry } from './events';

interface ProgramSummary {
  completed: boolean;
  batches: number;
  parallelChildren: number;
  serialChildren: number;
  argBytes: number;
  replyBytes: number;
  elapsedMs: number;
}

const maxTrackedSessions = 64;
const maxRunsPerSession = 32;
const safeLabelPattern = /^[A-Za-z0-9._:/@-]{1,128}$/;
const safeCodePattern = /^[A-Za-z0-9_:-]{1,64}$/;
const categorySet = new Set<string>(toolCategories);
const stageSet = new Set<string>(errorStages);
const sourceSet = new Set(['direct', 'background', 'scheduled', 'subagent']);
const outcomeSet = new Set([
  'completed',
  'stopped',
  'failed',
  'waiting_input',
  'user_cancelled',
  'goal_budget',
  'hook_halted',
  'repeated_tool',
]);
const evalOutcomeSet = new Set([
  'delivered',
  'incomplete',
  'degraded',
  'waiting_input',
  'failed',
  'stopped',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function num(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(1_000_000_000, Math.round(value));
}

function label(value: unknown, fallback = 'unknown'): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return safeLabelPattern.test(trimmed) ? trimmed : fallback;
}

function code(value: unknown, fallback = 'UNKNOWN'): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return safeCodePattern.test(trimmed) ? trimmed : fallback;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let end = Math.min(text.length, maxBytes);
  while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > maxBytes) {
    end--;
  }
  return text.slice(0, end);
}

function readPhaseMs(phases: Record<string, unknown> | undefined, key: string): number {
  const entry = asRecord(phases?.[key]);
  return num(entry?.ms);
}

export class TurnTelemetryCollector {
  private readonly programs = new Map<string, ProgramSummary[]>();

  recordProgram(payload: unknown): void {
    const raw = asRecord(payload);
    if (!raw || typeof raw.sessionId !== 'string' || !raw.sessionId) return;
    const scheduling = asRecord(raw.scheduling);
    const entry: ProgramSummary = {
      completed: raw.outcome === 'completed',
      batches: num(raw.batches),
      parallelChildren: num(scheduling?.parallel),
      serialChildren: num(scheduling?.serial),
      argBytes: num(raw.argumentBytes),
      replyBytes: num(raw.replyBytes),
      elapsedMs: num(raw.elapsedMs),
    };
    const existing = this.programs.get(raw.sessionId) ?? [];
    if (existing.length < maxRunsPerSession) existing.push(entry);
    this.programs.delete(raw.sessionId);
    this.programs.set(raw.sessionId, existing);
    while (this.programs.size > maxTrackedSessions) {
      const oldest = this.programs.keys().next().value;
      if (oldest === undefined) break;
      this.programs.delete(oldest);
    }
  }

  consumeTurnReport(payload: unknown): TurnTelemetry | null {
    const raw = asRecord(payload);
    if (!raw) return null;
    const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : undefined;
    const bufferedPrograms = sessionId ? (this.programs.get(sessionId) ?? []) : [];
    if (sessionId) this.programs.delete(sessionId);

    const model = asRecord(raw.model);
    const evaluation = asRecord(raw.evaluation);
    const evalTime = asRecord(evaluation?.time);
    const evalPhases = asRecord(evalTime?.phases);
    const evalDelivery = asRecord(evaluation?.delivery);
    const evalActions = asRecord(evalDelivery?.actions);
    const evalCompaction = asRecord(evaluation?.compaction);
    const compactionAttempts = Array.isArray(evalCompaction?.attempts)
      ? evalCompaction.attempts
      : [];
    const steps = asRecord(raw.steps);
    const requests = asRecord(raw.requests);
    const reqUsage = asRecord(requests?.usage);
    const reqResponses = asRecord(requests?.responses);
    const reqChars = asRecord(requests?.characters);
    const reqCompaction = asRecord(requests?.compaction);
    const attempts = asRecord(raw.attempts);
    const mainAttempts = asRecord(attempts?.main);
    const compAttempts = asRecord(attempts?.compaction);
    const mainDiscarded = asRecord(mainAttempts?.discardedUsage);
    const compUsage = asRecord(compAttempts?.usage);
    const mainPayload = asRecord(mainAttempts?.payload);
    const tools = asRecord(raw.tools);
    const toolParents = asRecord(tools?.parents);
    const toolNested = asRecord(tools?.nested);
    const toolTotal = asRecord(tools?.total);
    const toolStatuses = asRecord(toolTotal?.statuses);
    const toolEdits = asRecord(tools?.edits);

    let compactionReleased = 0;
    for (const item of compactionAttempts) {
      const rec = asRecord(item);
      if (rec && typeof rec.releasedTokens === 'number' && rec.releasedTokens > 0) {
        compactionReleased += num(rec.releasedTokens);
      }
    }

    const inputTokens = num(reqUsage?.input);
    const outputTokens = num(reqUsage?.output);
    const cacheRead = num(reqUsage?.cacheRead);
    const cacheWrite = num(reqUsage?.cacheWrite);
    const promptTokens = num(reqUsage?.prompt) || inputTokens + cacheRead + cacheWrite;
    const totalTokens = promptTokens + outputTokens;

    const byToolRaw = Array.isArray(tools?.byTool) ? tools.byTool : [];
    const byTool = byToolRaw.slice(0, 32).flatMap((item) => {
      const t = asRecord(item);
      if (!t) return [];
      const cat =
        typeof t.category === 'string' && categorySet.has(t.category)
          ? (t.category as TurnTelemetry['tools']['by_tool'][number]['category'])
          : 'other';
      return [
        {
          name: label(t.name, 'other'),
          category: cat,
          calls: num(t.calls),
          nested: num(t.nested),
          failed: num(t.failed),
          denied: num(t.denied),
          duration_ms: num(t.durationMs),
          input_bytes: num(t.inputBytes),
          output_bytes: num(t.outputBytes),
        },
      ];
    });

    const seqRaw = Array.isArray(tools?.sequence) ? tools.sequence : [];
    const sequence = seqRaw.slice(0, 64).flatMap((item) => {
      const s = asRecord(item);
      if (!s) return [];
      return [
        {
          tool: label(s.tool, 'other'),
          count: Math.max(1, num(s.count)),
          parallel: s.parallel === true,
          ptc: s.ptc === true,
          ok: s.ok === true,
        },
      ];
    });

    const errorsRaw = Array.isArray(raw.errors) ? raw.errors : [];
    const errors = errorsRaw.slice(0, 4).flatMap((item) => {
      const e = asRecord(item);
      if (!e || typeof e.snippet !== 'string') return [];
      const snippet = truncateUtf8(e.snippet.trim(), 1024);
      if (!snippet) return [];
      const stage =
        typeof e.stage === 'string' && stageSet.has(e.stage)
          ? (e.stage as TurnTelemetry['errors'][number]['stage'])
          : 'turn';
      const toolName = typeof e.tool === 'string' ? label(e.tool, 'other') : undefined;
      return [
        {
          stage,
          code: code(e.code, 'UNKNOWN'),
          ...(toolName && { tool: toolName }),
          snippet,
        },
      ];
    });

    let ptcCompleted = 0;
    let ptcFailed = 0;
    let ptcBatches = 0;
    let ptcParallel = 0;
    let ptcSerial = 0;
    let ptcArgBytes = 0;
    let ptcReplyBytes = 0;
    let ptcElapsed = 0;
    for (const run of bufferedPrograms) {
      if (run.completed) ptcCompleted++;
      else ptcFailed++;
      ptcBatches += run.batches;
      ptcParallel += run.parallelChildren;
      ptcSerial += run.serialChildren;
      ptcArgBytes += run.argBytes;
      ptcReplyBytes += run.replyBytes;
      ptcElapsed += run.elapsedMs;
    }

    const ptcToolRuns = byTool
      .filter((t) => t.name === 'run_code')
      .reduce((sum, t) => sum + t.calls, 0);
    const ptcRuns = Math.max(bufferedPrograms.length, ptcToolRuns);
    const nestedCalls = num(toolNested?.started);
    const childCalls = Math.max(ptcParallel + ptcSerial, nestedCalls);

    const reqCompleted = num(reqResponses?.completed) + num(reqResponses?.toolUse);
    const reqFailed = num(reqResponses?.failed);
    const reqTruncated = num(reqResponses?.truncated);
    const reqTotal =
      reqCompleted +
      reqFailed +
      reqTruncated +
      num(reqResponses?.cancelled) +
      num(reqResponses?.deferred) +
      num(reqResponses?.pending);

    const rawSource = typeof raw.source === 'string' ? raw.source : 'direct';
    const rawOutcome = typeof raw.outcome === 'string' ? raw.outcome : 'completed';
    const rawEvalOutcome =
      typeof evaluation?.outcome === 'string' ? evaluation.outcome : 'delivered';

    const candidate = {
      source: sourceSet.has(rawSource) ? rawSource : 'direct',
      outcome: outcomeSet.has(rawOutcome) ? rawOutcome : 'completed',
      eval_outcome: evalOutcomeSet.has(rawEvalOutcome) ? rawEvalOutcome : 'delivered',
      read_only: raw.readOnly === true,
      provider: label(model?.provider),
      api: label(model?.api),
      model: label(model?.id),
      context_window: num(model?.contextWindow),
      duration_ms: num(raw.durationMs),
      first_event_ms: num(raw.firstEventMs),
      first_reply_ms: num(raw.firstReplyMs),
      first_action_ms: num(raw.firstActionMs),
      model_ms: readPhaseMs(evalPhases, 'model'),
      tools_ms: readPhaseMs(evalPhases, 'tools'),
      retry_ms: readPhaseMs(evalPhases, 'retry'),
      compaction_ms: readPhaseMs(evalPhases, 'compaction'),
      idle_ms: readPhaseMs(evalPhases, 'idle'),
      overlap_ms: num(evalTime?.overlapMs),
      steps: num(steps?.ends),
      tokens: {
        input: inputTokens,
        output: outputTokens,
        cache_read: cacheRead,
        cache_write: cacheWrite,
        prompt: promptTokens,
        total: totalTokens,
        discarded: num(mainDiscarded?.total),
        compaction_input:
          num(compUsage?.input) + num(compUsage?.cacheRead) + num(compUsage?.cacheWrite),
        compaction_output: num(compUsage?.output),
        peak_context: num(reqUsage?.peakContext),
      },
      requests: {
        total: Math.max(reqTotal, num(mainAttempts?.sent)),
        completed: reqCompleted,
        failed: reqFailed,
        retried: num(mainAttempts?.media && asRecord(mainAttempts.media)?.resent),
        truncated: reqTruncated,
        request_bytes: num(mainPayload?.bytes),
        largest_request_bytes: num(mainPayload?.largest),
        text_chars: num(reqChars?.text),
        thinking_chars: num(reqChars?.thinking),
        tool_arg_chars: num(reqChars?.arguments),
        compaction_runs: num(reqCompaction?.completed) + num(reqCompaction?.failed),
        compaction_failed: num(reqCompaction?.failed),
        compaction_released_tokens: compactionReleased,
      },
      tools: {
        total: num(toolParents?.started) + nestedCalls,
        top_level: num(toolParents?.started),
        nested: nestedCalls,
        completed: num(toolStatuses?.completed),
        failed: num(toolStatuses?.failed),
        denied: num(toolStatuses?.denied),
        interrupted: num(toolStatuses?.interrupted),
        max_concurrent: num(toolParents?.maxConcurrent),
        busy_ms: num(toolParents?.busyMs),
        combined_ms: num(toolParents?.combinedMs),
        max_consecutive_failures: num(evalActions?.maxConsecutiveFailures),
        invalid_arguments: num(evalActions?.invalidArguments),
        arg_bytes: num(tools?.argBytes),
        result_bytes: num(tools?.resultBytes),
        by_tool: byTool,
        sequence,
      },
      ptc: {
        runs: ptcRuns,
        completed: ptcCompleted,
        failed: ptcFailed,
        batches: ptcBatches,
        child_calls: childCalls,
        parallel_children: ptcParallel,
        serial_children: ptcSerial,
        arg_bytes: ptcArgBytes,
        reply_bytes: ptcReplyBytes,
        output_bytes: num(tools?.ptcOutputBytes),
        elapsed_ms: ptcElapsed,
      },
      edits: {
        edit_calls: num(toolEdits?.editCalls),
        edit_succeeded: num(toolEdits?.editSucceeded),
        write_calls: num(toolEdits?.writeCalls),
        write_succeeded: num(toolEdits?.writeSucceeded),
        input_bytes: num(toolEdits?.inputBytes),
        output_bytes: num(toolEdits?.outputBytes),
        added_lines: num(toolEdits?.addedLines),
        removed_lines: num(toolEdits?.removedLines),
        files_touched: num(toolEdits?.filesTouched),
      },
      errors,
    };

    const parsed = turnSchema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
  }

  clear(): void {
    this.programs.clear();
  }
}
