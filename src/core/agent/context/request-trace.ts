import type { NormalizedUsageCost } from './usage-normalize';
import { compareResponses, type ResponseDiff, type ResponseSummary } from './request-response';
import type { DetailedProfileDiff, ProfileRoute, RequestProfile } from './request-profile';

export interface RequestTraceModel {
  provider: string;
  api: string;
  model: string;
  baseUrl?: string;
}

export interface RequestTraceUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  promptTokens: number;
  contextTokens: number;
  anomalies: readonly string[];
  invalid: boolean;
  cost?: NormalizedUsageCost;
}

export interface RequestTraceEntry {
  index: number;
  timestamp: number;
  elapsedMs?: number;
  accepted: boolean;
  model: RequestTraceModel;
  profile: RequestProfile;
  diff: DetailedProfileDiff;
  usage?: RequestTraceUsage;
  response?: ResponseSummary;
  responseDiff?: ResponseDiff;
}

const maxEntries = 32;

export class RequestTrace {
  private readonly items: RequestTraceEntry[] = [];
  private sequence = 0;

  record(input: {
    timestamp?: number;
    elapsedMs?: number;
    accepted: boolean;
    model: ProfileRoute;
    profile: RequestProfile;
    diff: DetailedProfileDiff;
    usage?: RequestTraceUsage;
    response?: ResponseSummary;
  }) {
    const previousResponse = this.items.at(-1)?.response;
    const responseDiff =
      input.response && previousResponse
        ? compareResponses(previousResponse, input.response)
        : undefined;
    const entry: RequestTraceEntry = {
      index: ++this.sequence,
      timestamp: input.timestamp ?? Date.now(),
      ...(input.elapsedMs !== undefined && { elapsedMs: input.elapsedMs }),
      accepted: input.accepted,
      model: {
        provider: input.model.provider,
        api: input.model.api,
        model: input.model.id,
        ...(input.model.baseUrl && { baseUrl: input.model.baseUrl }),
      },
      profile: input.profile,
      diff: input.diff,
      ...(input.usage && { usage: input.usage }),
      ...(input.response && { response: input.response }),
      ...(responseDiff && { responseDiff }),
    };
    this.items.push(entry);
    if (this.items.length > maxEntries) this.items.splice(0, this.items.length - maxEntries);
    return entry;
  }

  entries(): readonly RequestTraceEntry[] {
    return this.items;
  }

  latest(): RequestTraceEntry | undefined {
    return this.items.at(-1);
  }

  size() {
    return this.items.length;
  }

  clear() {
    this.items.length = 0;
  }
}
