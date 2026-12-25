export type Fields = Record<string, unknown>;
export function fields(value: unknown): Fields | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Fields;
}
export function count(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
}
export function delta(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
}
function label(value: unknown) {
  if (typeof value === 'string' && value.length <= 128 && /^[\w.:-]+$/.test(value)) return value;
}

export function totals(source: Fields | undefined, names: readonly string[]) {
  if (!source) return;
  const picked: Record<string, number> = {};
  for (const key of names) {
    const value = count(source[key]);
    if (value !== undefined) picked[key] = value;
  }
  if (Object.keys(picked).length) return picked;
}
export function positive<K extends string>(source: Fields | undefined, names: readonly K[]) {
  const picked: Partial<Record<K, number>> = {};
  if (source)
    for (const key of names) {
      const value = count(source[key]);
      if (value) picked[key] = value;
    }
  if (Object.keys(picked).length) return picked;
}
function responseTiming(source: Fields | undefined) {
  const result = totals(source, ['headerWaitMs', 'transportMs', 'gwMs', 'upMs']);
  if (result) return result;
}
function dispatchFields(value: unknown) {
  const dispatch = fields(value);
  if (!dispatch) return;
  const payload = fields(dispatch.payload);
  const ownership = fields(dispatch.ownership);
  const responses = fields(dispatch.responses);
  const timing = fields(dispatch.timing);
  const transfer = fields(dispatch.transfer);
  return {
    events: count(dispatch.events),
    payload: positive(payload, ['published', 'replaced', 'repaired', 'patched']),
    callbacks: positive(ownership, ['failed', 'rejected', 'cancelled', 'peakCallbacks']),
    fault: label(ownership?.fault),
    responses: positive(responses, [
      'received',
      'invalid',
      'interim',
      'failed',
      'rejected',
      'redirects',
    ]),
    barrier: label(responses?.barrier),
    timing: positive(timing, [
      'firstPayloadMs',
      'firstResponseMs',
      'firstEventMs',
      'hookMs',
      'transformMs',
      'uploadMs',
    ]),
    transfer: transfer
      ? {
          outcome: label(transfer.outcome),
          ...positive(transfer, [
            'uploaded',
            'shared',
            'cached',
            'images',
            'unique',
            'encodedBytes',
            'elapsedMs',
          ]),
        }
      : undefined,
  };
}
function deliveryFields(value: unknown) {
  const delivery = fields(value);
  if (!delivery) return;
  const reconciliation = fields(delivery.reconciliation);
  return {
    ...positive(delivery, [
      'frames',
      'visibleBytes',
      'thinkingBytes',
      'argumentBytes',
      'suppressed',
    ]),
    terminal: delivery.terminal === true,
    ...(reconciliation && {
      reconciliation: {
        via: label(reconciliation.via),
        ...positive(reconciliation, ['mismatches', 'converted', 'open']),
        text: positive(fields(reconciliation.text), [
          'changed',
          'missing',
          'terminalOnly',
          'joinedSurrogates',
          'skipped',
          'terminalBytes',
        ]),
        calls: positive(fields(reconciliation.calls), ['missing', 'terminalOnly']),
      },
    }),
    violation: label(delivery.violation),
  };
}
function wireFields(value: unknown) {
  const wire = fields(value);
  if (!wire) return;
  const usage = fields(wire.usage);
  const prefix = fields(wire.prefix);
  return {
    events: count(wire.events),
    relation: label(prefix?.relation),
    change: label(prefix?.epochReason),
    area: label(prefix?.firstArea),
    usage: usage
      ? {
          ...positive(usage, ['samples', 'malformed', 'decreases']),
          totalDelta: delta(usage.totalDelta),
          reasoningDelta: delta(usage.reasoningDelta),
        }
      : undefined,
  };
}
function prefixFields(value: unknown) {
  const prefix = fields(value);
  if (!prefix) return;
  const reuse = fields(prefix.reuse);
  return {
    relation: label(prefix.relation),
    ...positive(prefix, [
      'commonMessages',
      'sharedMessages',
      'previousMessages',
      'currentMessages',
      'sharedBytes',
      'commonBytes',
    ]),
    reuse: positive(reuse, [
      'previous',
      'current',
      'read',
      'write',
      'shared',
      'eligible',
      'observed',
    ]),
  };
}
const reasons = new Set([
  'stop',
  'toolUse',
  'error',
  'length',
  'aborted',
  'steered',
  'deferred',
  'pending',
]);
export function decodeAttempt(input: string) {
  if (typeof input !== 'string' || input.length > 512 * 1024) return;
  let source: Fields | undefined;
  try {
    source = fields(JSON.parse(input));
  } catch {
    return;
  }
  if (!source || typeof source.outcome !== 'string' || !reasons.has(source.outcome)) return;
  const status = count(source.httpStatus);
  const providerError = fields(source.providerError);
  const request = fields(source.request);
  const toolContext = fields(source.toolContext);
  return {
    identity: label(source.requestId),
    outcome: source.outcome,
    startedAt: count(source.startedAt),
    provider: label(source.provider),
    api: label(source.api),
    model: label(source.model),
    summary: source.summary === true,
    httpStatus: status !== undefined && status >= 100 && status <= 599 ? status : null,
    failure: label(source.failure) ?? null,
    mediaFallback: label(source.mediaFallback) ?? null,
    mediaRetry: label(source.mediaRetry) ?? null,
    durationMs: count(source.durationMs),
    firstEventMs: count(source.firstEventMs) ?? null,
    firstOutputMs: count(source.firstOutputMs) ?? null,
    longestEventGapMs: count(source.longestEventGapMs),
    eventCount: count(source.eventCount),
    outputCharacters: count(source.outputCharacters),
    inputTokens: count(source.inputTokens),
    outputTokens: count(source.outputTokens),
    cacheReadTokens: count(source.cacheReadTokens),
    cacheWriteTokens: count(source.cacheWriteTokens),
    imageCount: count(source.imageCount),
    omittedImageCount: count(source.omittedImageCount),
    ...positive(source, [
      'rememberedOmissionCount',
      'resizedImageCount',
      'invalidImageCount',
      'deferredImageCount',
      'failedImageResizeCount',
      'overBudgetImageCount',
    ]),
    request: totals(request, ['bytes', 'messages', 'tools', 'emptyBlocks']),
    toolContext: positive(toolContext, [
      'argumentBytes',
      'resultBytes',
      'itemCount',
      'largestBytes',
      'toolCount',
    ]),
    timing: responseTiming(fields(source.timing)),
    providerError: providerError
      ? {
          kind: label(providerError.kind),
          imageLimit: providerError.imageLimit === true,
          mediaRejected: providerError.mediaRejected === true,
          length: count(providerError.length),
        }
      : undefined,
    delivery: deliveryFields(source.delivery),
    dispatch: dispatchFields(source.dispatch),
    wire: wireFields(source.wire),
    prefix: prefixFields(source.prefix),
  };
}
export type AttemptRow = NonNullable<ReturnType<typeof decodeAttempt>>;
