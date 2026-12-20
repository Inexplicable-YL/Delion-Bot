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
  return 'unknown';
}

const advice = {
  authentication: '模型服务认证失败，请检查 API 密钥和服务地址。',
  permission: '模型服务拒绝访问，请确认账户有权使用所选模型。',
  quota: '模型服务额度不足，请检查余额或切换服务。',
  rate_limit: '请求过于频繁，请稍后再试或切换模型。',
  network: '模型连接中断，请检查网络和代理后重试。',
  provider_timeout: '模型服务响应超时，请稍后重试或切换模型。',
  provider_unavailable: '模型服务暂时不可用，请稍后重试或切换服务。',
  first_event_timeout: '模型服务迟迟未响应，请检查网络或延长首事件等待时间。',
  idle_timeout: '模型输出长时间停滞，请检查网络或延长空闲时限。',
  request_timeout: '模型请求超过总时限，请拆分任务或延长请求时限。',
  resume_timeout: '系统恢复后模型连接没有恢复，请检查网络后重试。',
  media: '模型服务无法处理附件，请减小图片或改用支持图片的模型。',
  rejected: '模型服务拒绝了请求，请检查输入和模型配置。',
  context_limit: '输入超过模型上下文上限，请压缩会话或切换到上下文更大的模型。',
  reply_loop: '模型反复输出相同内容，已停止生成。请调整要求或切换模型。',
  unknown: '模型请求失败，请检查模型服务配置后重试。',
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
    error: { code: failure, message: advice[failure] + status },
    ...(delay !== undefined && { details: { retryAfterMs: delay } }),
  };
  const errorMessage = overflow || failure === 'reply_loop' ? raw : (reason ?? advice[failure]);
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
    '未知错误'
  );
}
