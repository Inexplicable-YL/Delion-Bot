import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { requestProjection } from '../context-usage';
import { contextFootprint, footprintNotice } from '../footprint';
import { shortLabel } from '../text-navigation';
import { reportedCache } from './cache';
import { budgetReport } from './budget';
import { reminderReport } from './reminders';
import { sectionReport } from './sections';
import { runtimeReport } from './runtime';
import { calibrationReport } from './usage';
import { requestReport } from '../inspection/request-structure';
import { compactionReport } from './compaction';
import { costReport } from '../cost-accounting';
import { forecastContext, forecastNotice } from '../footprint-forecast';
import { projectionIntegrity } from '../projection-integrity';
import { toolReductions } from './reductions';
import { mediaCosts, mediaSummary, messageCosts, turnCosts } from './messages';
import { reportPage, type ContextQuery } from './page';
import { hostPorts, type SqlDatabase } from '../../../ports';
import { countDiagnostic } from '../../../data/diagnostics/health';
import { queryTrace } from '../../../data/diagnostics/trace';
import { toolDiagnostics } from '../../../data/tool-diagnostics';

type ProjectionArguments = Parameters<typeof requestProjection>;
type Estimate = ProjectionArguments[2];
type ResolveSystem = ProjectionArguments[3];

function modelCostRates(model: ProjectionArguments[1]) {
  if (!('cost' in model)) return undefined;
  const raw = (model as { cost?: unknown }).cost;
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  const rate = (key: string) => {
    const value = record[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
  };
  return {
    id: model.id,
    provider: model.provider,
    cost: {
      input: rate('input'),
      output: rate('output'),
      cacheRead: rate('cacheRead'),
      cacheWrite: rate('cacheWrite'),
    },
  };
}

function declarations(
  messages: readonly AgentMessage[],
  estimate: Estimate,
  resolveSystem: ResolveSystem,
  tool?: string,
) {
  const system = resolveSystem(messages.filter((message) => message.role === 'system'));
  const rows = [];
  for (const definition of system?.toolsAdded ?? []) {
    if (tool && tool !== definition.name) continue;
    const tokens = estimate({
      role: 'system',
      timestamp: 0,
      content: '',
      toolsAdded: [definition],
    });
    rows.push({ tool: shortLabel(definition.name, 128), tokens });
  }
  return rows.sort((a, b) => b.tokens - a.tokens);
}

function stageRecorder(resolveSystem: ResolveSystem) {
  const rows: { stage: string; messages: number; tokens: number; saved?: number }[] = [];
  const observe = (stage: string, messages: readonly AgentMessage[], estimate: Estimate) => {
    const system = resolveSystem(messages.filter((message) => message.role === 'system'));
    let tokens = system ? estimate(system) : 0;
    for (const message of messages) if (message.role !== 'system') tokens += estimate(message);
    const previous = rows.at(-1);
    rows.push({
      stage,
      messages: messages.length,
      tokens,
      ...(previous && { saved: previous.tokens - tokens }),
    });
  };
  return { rows, observe };
}

function traceReport(
  query: ContextQuery,
  window: number,
  db: Pick<SqlDatabase, 'prepare'>,
  sessionId: string,
) {
  const { total, entries } = queryTrace(db, { sessionId, limit: 512 });
  const ids = new Map<string, number>();
  const alias = (id: string | null) => {
    if (id === null) return undefined;
    if (!ids.has(id)) ids.set(id, ids.size + 1);
    return ids.get(id);
  };
  const rows = entries.map(({ id, parentId, turnId, at, attributes, ...entry }) => {
    const { attemptId: _attempt, traceId: _trace, toolUseId: _tool, ...details } = attributes;
    const { httpStatus, failure, inputTokens, outputTokens } = details;
    return {
      ...entry,
      id: alias(id),
      parent: alias(parentId),
      turn: alias(turnId),
      at: new Date(at).toISOString(),
      ...(entry.kind === 'request' ? { httpStatus, failure, inputTokens, outputTokens } : details),
    };
  });
  return reportPage(query, window, { recorded: total }, rows);
}

export function inspectProjection(
  query: ContextQuery,
  branch: readonly SessionEntry[],
  history: AgentMessage[],
  model: ProjectionArguments[1],
  estimateTokens: Estimate,
  resolveSystem: ResolveSystem,
  view?: ProjectionArguments[4],
  sessionId?: string,
) {
  if (query.context === 'attempts' || query.context === 'audit' || query.context === 'trace') {
    if (!sessionId) throw new Error('Session diagnostics are unavailable.');
    const db = hostPorts().database();
    if (query.context === 'trace') return traceReport(query, model.contextWindow, db, sessionId);
    if (query.context === 'audit') {
      const { programs, children, calls } = toolDiagnostics(db, sessionId);
      return reportPage(query, model.contextWindow, { programs, children }, calls.reverse());
    }
    const records = db
      .prepare('SELECT metrics FROM model_attempts WHERE session_id=? ORDER BY id DESC')
      .all(sessionId) as { metrics: string }[];
    const rows = records.flatMap(({ metrics }) => {
      try {
        return [JSON.parse(metrics) as { outcome: string }];
      } catch {
        countDiagnostic('corrupt', 'model_attempts');
        return [];
      }
    });
    const completed = rows.filter(({ outcome }) => outcome !== 'steered' && outcome !== 'aborted');
    const errors = completed.filter(({ outcome }) => outcome === 'error').length;
    const failureRate = completed.length ? errors / completed.length : null;
    return reportPage(query, model.contextWindow, { errors, failureRate }, rows);
  }
  if (query.context === 'cache') {
    const { summary, rows } = reportedCache(branch);
    return reportPage(query, model.contextWindow, summary, rows);
  }
  let original: readonly AgentMessage[] = history;
  const stages = query.context === 'stages' ? stageRecorder(resolveSystem) : undefined;
  const projection = requestProjection(
    history,
    model,
    estimateTokens,
    resolveSystem,
    view,
    query.context === 'reductions'
      ? (stage, messages) => {
          if (stage === 'model input') original = messages;
        }
      : stages?.observe,
  );
  const { estimate, inputLimit } = projection;
  const context = projection.context(projection.prepared);
  stages?.observe('collaboration', context, estimate);
  const fitted = projection.fit(context);
  const { messages } = fitted;
  const window = model.contextWindow;
  const { tool } = query;
  const summary = {
    projectedEstimate: fitted.tokens,
    textEstimator: projection.encoding ?? 'density',
  };
  const overviewSummary = () => {
    const measured = projection.measure(fitted, branch);
    const calibrated = view?.usageCalibration
      ? view.usageCalibration.adjustMeasured(model, measured)
      : measured;
    const report = contextFootprint(messages, estimate, resolveSystem);
    const limit = Math.min(inputLimit, view?.autoCompactAt ?? inputLimit);
    const forecast = forecastContext(history, {
      window,
      inputLimit,
      autoCompactAt: view?.autoCompactAt,
      currentTokens: calibrated.tokens,
    }).summary;
    return {
      window,
      inputLimit,
      responseReserve: window - inputLimit,
      ...(view?.autoCompactAt !== undefined && { autoCompactAt: view.autoCompactAt }),
      ...summary,
      reported: measured.reported,
      ...(calibrated.tokens !== measured.tokens && { calibratedUsed: calibrated.tokens }),
      estimatedSuffix: calibrated.trailing,
      used: calibrated.tokens,
      remaining: Math.max(0, limit - calibrated.tokens),
      ...(calibrated.tokens > limit && { excess: calibrated.tokens - limit }),
      turns: report.turns,
      rounds: report.rounds,
      images: report.images,
      issues: report.issues,
      categories: report.categories,
      sections: report.sections,
      ...(forecast.samples > 0 && { forecast }),
      integrity: projectionIntegrity(messages, {
        model,
        maxImagesPerMessage: model.inputLimits?.images?.maxPerMessage,
      }).summary,
      advice: [footprintNotice(report), forecastNotice(forecast)].filter(Boolean).join(' '),
    };
  };
  switch (query.context) {
    case 'stages': {
      const { rows, observe } = stages!;
      observe('earlier replies', messages, estimate);
      return reportPage(
        query,
        window,
        { ...summary, saved: rows[0]!.tokens - fitted.tokens },
        rows,
      );
    }
    case 'integrity': {
      const integrity = projectionIntegrity(messages, {
        model,
        maxImagesPerMessage: model.inputLimits?.images?.maxPerMessage,
      });
      const rows = integrity.violations.map((violation) => ({
        code: violation.code,
        ...(violation.index !== undefined && { index: violation.index }),
        ...(violation.toolCallId && { toolCallId: shortLabel(violation.toolCallId, 128) }),
        ...(violation.count !== undefined && { count: violation.count }),
      }));
      return reportPage(query, window, { ...summary, ...integrity.summary }, rows);
    }
    case 'forecast': {
      const forecast = forecastContext(history, {
        window,
        inputLimit,
        autoCompactAt: view?.autoCompactAt,
        currentTokens: fitted.tokens,
      });
      return reportPage(
        query,
        window,
        { ...summary, forecast: forecast.summary },
        forecast.steps.slice().reverse(),
      );
    }
    case 'reductions': {
      const report = toolReductions(original, messages, estimate, tool);
      return reportPage(query, window, { ...summary, ...report.summary }, report.rows);
    }
    case 'messages':
      return reportPage(query, window, summary, messageCosts(messages, estimate, tool));
    case 'turns':
      return reportPage(query, window, summary, turnCosts(messages, estimate));
    case 'media': {
      const rows = mediaCosts(messages, estimate, tool, model.inputLimits?.images?.resize, model);
      return reportPage(query, window, { ...summary, media: mediaSummary(rows) }, rows);
    }
    case 'declarations': {
      const rows = declarations(messages, estimate, resolveSystem, tool);
      return reportPage(
        query,
        window,
        { ...summary, declarationEstimate: rows.reduce((sum, row) => sum + row.tokens, 0) },
        rows,
      );
    }
    case 'sections': {
      const report = sectionReport(messages, estimate, resolveSystem);
      return reportPage(query, window, { ...summary, ...report.summary }, report.rows);
    }
    case 'runtime': {
      const report = runtimeReport(messages, estimate);
      return reportPage(query, window, { ...summary, ...report.summary }, report.rows);
    }
    case 'reminders': {
      const report = reminderReport(history, estimate);
      return reportPage(query, window, { ...summary, ...report.summary }, report.rows);
    }
    case 'budget': {
      const report = budgetReport(history, {
        window,
        inputLimit,
        autoCompactAt: view?.autoCompactAt,
        currentTokens: fitted.tokens,
      });
      return reportPage(query, window, { ...summary, ...report.summary }, report.rows);
    }
    case 'cost': {
      const rates = modelCostRates(model);
      const report = costReport(branch, {
        ...(rates && { model: rates }),
        window,
      });
      return reportPage(query, window, { ...summary, ...report.summary }, report.rows);
    }
    case 'calibration': {
      const report = calibrationReport(view?.usageCalibration, view?.calibration);
      return reportPage(query, window, { ...summary, ...report.summary }, [
        ...report.rows,
        ...report.toolRows,
      ]);
    }
    case 'requests': {
      const report = requestReport(view?.requestTrace);
      return reportPage(query, window, { ...summary, ...report.summary }, report.rows);
    }
    case 'compaction': {
      const report = compactionReport({
        branch,
        diagnostics: view?.compactionDiagnostics,
        modelId: model.id,
        window,
        estimate,
      });
      return reportPage(query, window, { ...summary, ...report.summary }, report.rows);
    }
    case 'tools': {
      const rows = contextFootprint(messages, estimate, resolveSystem)
        .tools.filter((row) => !tool || row.name === tool)
        .map((row) => ({ ...row, name: shortLabel(row.name, 128) }));
      return reportPage(query, window, summary, rows);
    }
    case 'overview':
      return reportPage(query, window, overviewSummary());
    case 'snapshot': {
      const sections = sectionReport(messages, estimate, resolveSystem);
      const runtime = runtimeReport(messages, estimate);
      const reminders = reminderReport(history, estimate);
      const budget = budgetReport(history, {
        window,
        inputLimit,
        autoCompactAt: view?.autoCompactAt,
        currentTokens: fitted.tokens,
      });
      const rates = modelCostRates(model);
      const cost = costReport(branch, { ...(rates && { model: rates }), window });
      const calibration = calibrationReport(view?.usageCalibration, view?.calibration);
      const requests = requestReport(view?.requestTrace);
      const compaction = compactionReport({
        branch,
        diagnostics: view?.compactionDiagnostics,
        modelId: model.id,
        window,
        estimate,
      });
      const cache = reportedCache(branch);
      const integrity = projectionIntegrity(messages, {
        model,
        maxImagesPerMessage: model.inputLimits?.images?.maxPerMessage,
      });
      const media = mediaSummary(
        mediaCosts(messages, estimate, undefined, model.inputLimits?.images?.resize, model),
      );
      return reportPage(query, window, {
        overview: overviewSummary(),
        media,
        sections: {
          ...sections.summary,
          topSections: sections.rows.slice(0, 5).map(({ name, source, tokens }) => ({
            name,
            source,
            tokens,
          })),
        },
        runtime: runtime.summary,
        reminders: reminders.summary,
        budget: budget.summary,
        cost: {
          ...cost.summary,
          models: cost.summary.models.slice(0, 4),
        },
        calibration: calibration.summary,
        requests: requests.summary,
        compaction: compaction.summary,
        cache: cache.summary,
        integrity: integrity.summary,
      });
    }
  }
}
