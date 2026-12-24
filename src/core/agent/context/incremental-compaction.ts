import type { AgentSession, SessionBeforeCompactEvent } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { resolveModel, type SessionModel } from '../model/model-runtime';
import { requirePiSync } from '../session/store';
import { compactionWindow } from './compaction';
import { resolveCompactionBudgets } from './provider-budget';
import type { planCompaction } from './compaction-plan';
import { messageTokens } from './context-usage';
import {
  combinedUsage,
  historySegments,
  SegmentPreview,
  segmentRecord,
  rebuildHandoff,
} from './compaction-segments';
import { summaryRequests } from './summary-request';
import { checkSummaryQuality } from './summary-quality';
import { repairSummary } from './summary-structure';
import { userTurn } from './journal/operations';

type Plan = Extract<Awaited<ReturnType<typeof planCompaction>>, { kind: 'summary' }>;

export function incrementalCompaction(
  session: AgentSession,
  stream: AgentSession['agent']['streamFunction'],
  selection?: () => SessionModel | undefined,
) {
  const preview = new SegmentPreview();
  let generation = 0;
  const clear = () => {
    generation++;
    preview.clear();
  };
  function writer(target: Plan['target'], focus?: string) {
    const source = session.model!;
    const model = target?.model ?? source;
    const thinking = target?.thinking ?? session.thinkingLevel;
    const window = compactionWindow(model);
    const route = JSON.stringify([
      source.provider,
      source.id,
      source.baseUrl,
      model.provider,
      model.api,
      model.id,
      model.baseUrl,
      window,
      thinking,
      focus,
    ]);
    const pi = requirePiSync();
    const groups = (messages: AgentMessage[]) =>
      historySegments(messages, resolveCompactionBudgets(window).segmentGroupTokens, (message) =>
        messageTokens(
          message,
          pi.estimateTokens,
          model.id,
          model.inputLimits?.images?.resize,
          model,
        ),
      );
    const generate = async (messages: AgentMessage[], signal: AbortSignal) => {
      signal.throwIfAborted();
      const request = summaryRequests(
        { messagesToSummarize: messages, turnPrefixMessages: [] },
        window,
        focus,
        model.id,
      );
      if (!request?.messagesToSummarize.length)
        throw new Error('Summarization failed: segment exceeds context budget');
      const generated = await pi.generateSummaryWithUsage(
        request.messagesToSummarize,
        model,
        undefined,
        undefined,
        undefined,
        signal,
        focus,
        undefined,
        thinking,
        stream,
        undefined,
        session.settingsManager.getRetrySettings(),
      );
      const repaired = repairSummary(generated.text);
      const quality = checkSummaryQuality(repaired.text);
      if (!quality.usable) throw new Error('Summarization failed: ' + quality.issues.join(', '));
      return { ...generated, text: quality.normalized };
    };
    return { route, groups, generate };
  }
  async function prepare() {
    const epoch = ++generation;
    const selected = selection?.();
    const target = selected ? await resolveModel(selected) : undefined;
    if (epoch !== generation || !session.model) return;
    const pi = requirePiSync();
    const { messages } = pi.buildSessionProjection(session.sessionManager.getBranch());
    const history = messages
      .slice(messages.findLastIndex((message) => message.role === 'compactionSummary') + 1)
      .filter((message) => message.role !== 'system');
    const { keepRecentTokens } = session.settingsManager.getCompactionSettings(session.model);
    let boundary = -1;
    let recent = 0;
    let turn: string | undefined;
    for (let index = history.length - 1; index >= 0; index--) {
      const message = history[index]!;
      recent += Math.min(
        pi.estimateTokens(message),
        messageTokens(
          message,
          pi.estimateTokens,
          session.model.id,
          session.model.inputLimits?.images?.resize,
          session.model,
        ),
      );
      if (message.role !== 'user') continue;
      const id = userTurn(message);
      if (boundary >= 0 && (!turn || id !== turn)) break;
      if (recent >= keepRecentTokens) {
        boundary = index;
        turn = id;
      }
    }
    if (boundary <= 0) return;
    const { route, groups, generate } = writer(target);
    const segment = groups(history.slice(0, boundary))[0];
    if (segment) preview.start(route, segment, generate);
  }
  async function compact(plan: Plan, event: SessionBeforeCompactEvent) {
    generation++;
    const { preparation, signal, customInstructions } = event;
    const { firstKeptEntryId, tokensBefore, fileOps } = preparation;
    const { route, groups, generate } = writer(plan.target, customInstructions);
    const cached = await preview.take(route, plan.messages.slice(0, plan.historyLength), signal);
    const records = [];
    const usage = [];
    if (cached) {
      records.push(segmentRecord(plan.messages.slice(0, cached.length), cached.value.text));
      usage.push(cached.value.usage);
    }
    for (const messages of [
      ...groups(plan.messages.slice(cached?.length ?? 0, plan.historyLength)),
      ...groups(plan.messages.slice(plan.historyLength)),
    ]) {
      const result = await generate(messages, signal);
      signal.throwIfAborted();
      records.push(segmentRecord(messages, result.text));
      usage.push(result.usage);
    }
    if (!records.length) return;
    const { summary, segments } = rebuildHandoff(
      plan.previousSummary,
      plan.previousDetails,
      records,
      plan.evidence,
      plan.window,
      session.model!.id,
    );
    const modifiedFiles = [...new Set([...fileOps.written, ...fileOps.edited])];
    return {
      summary,
      firstKeptEntryId,
      tokensBefore,
      usage: combinedUsage(usage),
      details: {
        segments,
        modifiedFiles,
        readFiles: [...fileOps.read].filter((path) => !modifiedFiles.includes(path)),
      },
    };
  }
  return { clear, compact, prepare };
}
