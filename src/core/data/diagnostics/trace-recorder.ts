import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { SqlDatabase } from '../../ports';
import { logEvent } from './health';
import { recordTrace, type StoredTraceKind, type TraceInput } from './trace';

type Payload = Record<string, unknown>;
type Mapped = Omit<TraceInput, 'sessionId' | 'turnId' | 'kind'>;

interface TraceSource {
  channel: string;
  kind: StoredTraceKind;
  map(payload: Payload): Mapped | undefined;
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
const number = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const object = (value: unknown): Payload =>
  value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};

function pick(source: Payload, keys: readonly string[]): Payload {
  const output: Payload = {};
  for (const key of keys) if (source[key] !== undefined) output[key] = source[key];
  return output;
}

function counts(value: unknown): Payload {
  const output: Payload = {};
  for (const [key, count] of Object.entries(object(value)).slice(0, 32))
    if (typeof count === 'number' && /^[a-z][a-z\d-]{0,63}$/i.test(key)) output[key] = count;
  return output;
}

const sources: readonly TraceSource[] = [
  {
    channel: 'nisyro.agent.context.compaction',
    kind: 'compaction',
    map: ({ type, attempt: value }) => {
      if (type !== 'finish' && type !== 'fail') return undefined;
      const attempt = object(value);
      const audit = object(attempt.audit);
      return {
        spanId: text(attempt.id),
        name: text(attempt.reason) ?? 'compaction',
        status: text(attempt.outcome) ?? 'unknown',
        at: number(attempt.startedAt),
        durationMs: number(attempt.durationMs),
        attributes: {
          ...pick(attempt, [
            'model',
            'targetModel',
            'failureCode',
            'beforeTokens',
            'afterTokens',
            'beforeMessages',
            'afterMessages',
            'segments',
            'savedTokens',
            'reductionPercent',
          ]),
          ...(attempt.usage !== undefined && {
            usage: pick(object(attempt.usage), ['input', 'output', 'cacheRead', 'cacheWrite']),
          }),
          ...(attempt.audit !== undefined && {
            audit: { ...pick(audit, ['valid', 'errors', 'warnings']), codes: counts(audit.codes) },
          }),
        },
      };
    },
  },
  {
    channel: 'nisyro.agent.context.integrity',
    kind: 'context',
    map: ({ violations, codes }) => ({
      name: 'integrity',
      status: 'invalid',
      attributes: { violations: number(violations), codes: counts(codes) },
    }),
  },
  {
    channel: 'nisyro.agent.context.budget',
    kind: 'context',
    map: (payload) => ({
      name: 'budget',
      status: text(payload.risk) ?? 'unknown',
      attributes: pick(payload, [
        'model',
        'tokens',
        'projectedTokens',
        'window',
        'inputLimit',
        'autoCompactAt',
        'historyMessages',
        'sentMessages',
      ]),
    }),
  },
  {
    channel: 'nisyro.hook.event',
    kind: 'hook',
    map: (payload) =>
      number(payload.executed) || number(payload.errors)
        ? {
            spanId: text(payload.eventId),
            parentId: text(payload.toolUseId),
            name: text(payload.event) ?? 'hook',
            status: text(payload.status) ?? 'unknown',
            durationMs: number(payload.duration),
            attributes: pick(payload, [
              'candidates',
              'executed',
              'skipped',
              'errors',
              'blockedBy',
              'rewrites',
              'inputBytes',
              'outputBytes',
              'changedInput',
              'changedResult',
              'requestedApproval',
              'deferred',
            ]),
          }
        : undefined,
  },
  {
    channel: 'nisyro.hook.run',
    kind: 'hook',
    map: (payload) => {
      const trace = object(payload.trace);
      return {
        spanId: text(trace.id),
        parentId: text(trace.eventId),
        name: 'run',
        status: text(payload.status) ?? 'unknown',
        at: number(payload.at),
        durationMs: number(payload.duration),
        attributes: {
          ...pick(payload, ['event', 'ruleId', 'toolUseId']),
          ...pick(trace, [
            'action',
            'format',
            'source',
            'scope',
            'stage',
            'cause',
            'queueMs',
            'executionMs',
            'inputBytes',
            'stdoutBytes',
            'stderrBytes',
            'effects',
            'truncated',
            'processKilled',
            'termination',
          ]),
        },
      };
    },
  },
  {
    channel: 'nisyro.hook.permission',
    kind: 'hook',
    map: (payload) => ({
      parentId: text(payload.toolUseId),
      name: 'permission',
      status: text(payload.outcome) ?? 'unknown',
      attributes: pick(payload, ['kind', 'source', 'preflight', 'request', 'updated']),
    }),
  },
];

export const traceChannels = sources.map(({ channel }) => channel);

export function startTraceRecorder(database: () => Pick<SqlDatabase, 'prepare'>): () => void {
  const listeners = sources.map(({ channel, kind, map }) => {
    const listener = (message: unknown) => {
      try {
        const payload = object(message);
        const attempt = object(payload.attempt);
        const sessionId = text(payload.sessionId) ?? text(attempt.sessionId);
        if (!sessionId) return;
        const turnId = text(payload.turnId) ?? text(attempt.turnId);
        const mapped = map(payload);
        if (mapped)
          recordTrace(database, { ...mapped, kind, sessionId, ...(turnId && { turnId }) });
      } catch (error) {
        logEvent('error', 'trace', 'record-failed', { error, data: { channel } });
      }
    };
    subscribe(channel, listener);
    return { channel, listener };
  });
  return () => {
    for (const { channel, listener } of listeners) unsubscribe(channel, listener);
  };
}
