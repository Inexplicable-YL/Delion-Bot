import { classifyLLMError, type LLMErrorReason } from '../turn/provider/llm-error-classifier';
const fallback: Partial<Record<LLMErrorReason, Failure>> = {
  auth: 'authentication',
  timeout: 'provider_timeout',
  rate_limited: 'rate_limit',
  tpm_rate_limited: 'rate_limit',
  usage_limit: 'quota',
  credits_exhausted: 'quota',
  bad_request: 'rejected',
  content_filter: 'rejected',
  server_error: 'provider_unavailable',
  overloaded: 'provider_unavailable',
  network: 'network',
  reply_loop: 'reply_loop',
};
import { t as i18nT } from '../../protocol/i18n';
import type { AssistantMessage, ProviderResponse } from '@earendil-works/pi-ai';
import { mediaRetry } from './request-media';
import { messageRetryDelayMs } from './retry-hint';

export type StreamTimeout =
  'first_event_timeout' | 'idle_timeout' | 'request_timeout' | 'resume_timeout';

export type Failure =
  | StreamTimeout
  | 'reply_loop'
  | 'media'
  | 'authentication'
  | 'permission'
  | 'quota'
  | 'rate_limit'
  | 'context_limit'
  | 'network'
  | 'provider_timeout'
  | 'provider_unavailable'
  | 'rejected'
  | 'unknown';

function failureKind(message: string, status?: number): Failure {
  if (status === 401) return 'authentication';
  if (status === 403) return 'permission';
  if (/\b401\b|invalid (?:api[ _-]?key|token)|authentication failed|unauthorized/i.test(message))
    return 'authentication';
  if (/\b403\b|permission denied|forbidden/i.test(message)) return 'permission';
  if (
    /insufficient[_ ]quota|billing|credit balance|out of credits|quota exceeded|usage limit reached|out of budget|usage_limit_exceeded|UsageLimitError|available balance|"code"\s*:\s*"?1308\b/i.test(
      message,
    )
  )
    return 'quota';
  if (/content[_ ](?:filter|policy|error)|safety rejection/i.test(message)) return 'rejected';
  if (status === 429 || /\b429\b|rate[_ -]?limit|too many requests/i.test(message))
    return 'rate_limit';
  if (
    /context[_ ](?:length|window)|too many (?:input )?tokens|prompt is too long|input is too long/i.test(
      message,
    )
  )
    return 'context_limit';
  if (mediaRetry(message)) return 'media';
  if (status === 408 || status === 504 || /\b(?:408|504)\b|ETIMEDOUT|timed? ?out/i.test(message))
    return 'provider_timeout';
  if (
    /ECONN(?:RESET|REFUSED|ABORTED)|EPIPE|ENETUNREACH|EHOSTUNREACH|ERR_NETWORK_CHANGED|UND_ERR_SOCKET|terminated|premature close|unexpected (?:EOF|end of stream)|stream (?:disconnected|ended|was interrupted)|other side closed|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|network error|connection (?:closed|lost|reset)/i.test(
      message,
    )
  )
    return 'network';
  if (
    (status && status >= 500 && status < 600) ||
    /\b5\d\d\b|overloaded|service unavailable/i.test(message)
  )
    return 'provider_unavailable';
  if (status === 400 || status === 422) return 'rejected';
  return fallback[classifyLLMError(message)] ?? 'unknown';
}

const advice = {
  authentication: 'core.model_service_authentication_failed',
  permission: 'core.access_is_denied_by',
  quota: 'core.the_model_service_quota',
  rate_limit: 'core.requests_are_too_frequent',
  network: 'core.the_model_connection_is',
  provider_timeout: 'core.the_model_service_response',
  provider_unavailable: 'core.the_model_service_is',
  first_event_timeout: 'core.the_model_service_has',
  idle_timeout: 'core.model_output_stalls_for',
  request_timeout: 'core.the_model_request_exceeds',
  resume_timeout: 'core.the_model_connection_is_2',
  media: 'core.the_model_service_cannot',
  rejected: 'core.the_request_was_rejected',
  context_limit: 'core.the_input_exceeds_the',
  reply_loop: 'core.the_model_repeatedly_outputs',
  unknown: 'core.the_model_request_failed',
};

export function streamFailure(
  message: AssistantMessage,
  response: ProviderResponse | undefined,
  kind: StreamTimeout | 'reply_loop' | undefined,
  piRetryable: boolean,
  overflow: boolean,
) {
  const raw = message.errorMessage ?? '';
  const failure = kind ?? (overflow ? 'context_limit' : failureKind(raw, response?.status));

  const header = Object.entries(response?.headers ?? {})
    .find(([key]) => key.toLowerCase() === 'x-should-retry')?.[1]
    .trim()
    .toLowerCase();
  let reason: string | undefined;
  if (header !== 'false') {
    if (failure === 'rate_limit') reason = 'Rate limit';
    else if (failure === 'network') reason = 'Network error';
    else if (failure.endsWith('_timeout')) reason = 'Timeout';
    else if (failure === 'provider_unavailable') reason = 'Service unavailable';
    else if (failure === 'unknown' && (header === 'true' || piRetryable))
      reason = 'Please retry your request';
  }
  const delay = reason ? messageRetryDelayMs(raw, Infinity) : undefined;
  const status = response && response.status >= 400 ? ' (HTTP ' + response.status + ')' : '';
  const diagnostic = {
    type: 'nisyro.model.failure',
    timestamp: Date.now(),
    error: { code: failure, message: i18nT(advice[failure]) + status },
    ...(delay !== undefined && { details: { retryAfterMs: delay } }),
  };
  const errorMessage =
    overflow || failure === 'reply_loop' ? raw : (reason ?? i18nT(advice[failure]));
  return {
    failure,
    message: {
      ...message,
      errorMessage,
      diagnostics: [...(message.diagnostics ?? []), diagnostic],
    },
  };
}

export function modelError(message: AssistantMessage) {
  return (
    message.diagnostics?.findLast(({ type }) => type === 'nisyro.model.failure')?.error?.message ??
    message.errorMessage ??
    i18nT('core.unknown_error')
  );
}
