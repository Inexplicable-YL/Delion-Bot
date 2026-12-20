import { t as i18nT } from '../../../core/protocol/i18n';
import { providerNames, type SiteProvider } from '../contract';

export interface DeployFailure {
  provider: SiteProvider | null;
  stage: string;
  status: number | null;
  code: string | null;
  message: string;
  retryable: boolean;
}

export class DeployError extends Error {
  constructor(readonly failure: DeployFailure) {
    super(failure.message);
    this.name = 'DeployError';
  }
}

export const retryableStatus = new Set([408, 429, 500, 502, 503, 504]);

const retryableCodes = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETDOWN',
  'ENETUNREACH',
  'ENOTFOUND',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function causeCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; current && depth < 4; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

const networkReasons: [RegExp, string][] = [
  [/ERR_INVALID_ARGUMENT/, 'deploy.the_request_could_not'],
  [
    /ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED|ENOTFOUND|EAI_AGAIN/,
    'deploy.the_domain_name_cannot',
  ],
  [
    /ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ENETDOWN|ENETUNREACH/,
    'deploy.this_computer_cannot_connect',
  ],
  [/ERR_PROXY|ERR_TUNNEL_CONNECTION_FAILED/, 'deploy.unable_to_connect_to_2'],
  [/ERR_CONNECTION_REFUSED|ECONNREFUSED/, 'deploy.the_other_party_refused'],
  [
    /ERR_CONNECTION_(RESET|CLOSED|ABORTED)|ERR_EMPTY_RESPONSE|ECONNRESET/,
    'deploy.the_connection_was_disconnected',
  ],
  [/TIMED_OUT|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT/, 'deploy.connection_timeout'],
  [/ERR_CERT_COMMON_NAME_INVALID/, 'deploy.the_domain_name_on'],
  [/ERR_CERT_/, 'deploy.invalid_https_certificate'],
  [/ERR_SSL_|ERR_BAD_SSL|VERSION_OR_CIPHER_MISMATCH/, 'deploy.the_https_connection_is'],
];

export function plainNetwork(message: string): string {
  const code = message.match(/net::ERR_[A-Z_]+|\bE[A-Z]{3,}\b/)?.[0];
  const known = networkReasons.find(([pattern]) => pattern.test(message))?.[1];
  if (known) return `${i18nT(known)}，${code ?? message.slice(0, 80)}`;
  return message.slice(0, 120) || i18nT('deploy.network_error');
}

export const unsent = (failure: DeployFailure) =>
  failure.status === null && /ERR_INVALID_ARGUMENT/.test(failure.message);

export function networkFailure(
  provider: SiteProvider | null,
  stage: string,
  error: unknown,
): DeployError {
  if (error instanceof DeployError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const code = causeCode(error);
  const name = error instanceof Error ? error.name : '';
  const retryable =
    name === 'TimeoutError' ||
    (code !== null && retryableCodes.has(code)) ||
    message === 'fetch failed' ||
    (message.startsWith('net::ERR_') && !/^net::ERR_(CERT|SSL|INVALID_ARGUMENT)/.test(message));
  return new DeployError({ provider, stage, status: null, code, message, retryable });
}

export function platformFailure(
  provider: SiteProvider,
  stage: string,
  status: number,
  code: string | null,
  message: string,
): DeployError {
  return new DeployError({
    provider,
    stage,
    status,
    code,
    message,
    retryable: retryableStatus.has(status),
  });
}

export function localFailure(stage: string, message: string, provider: SiteProvider | null = null) {
  return new DeployError({ provider, stage, status: null, code: null, message, retryable: false });
}

export function failureOutcome(error: unknown, provider: SiteProvider | null, stage: string) {
  const failure =
    error instanceof DeployError ? error.failure : networkFailure(provider, stage, error).failure;
  return { ok: false as const, error: failure };
}

const tokenRejected = new Set([400, 401, 403]);

export function plainCredentialRefusal(
  failure: DeployFailure,
  provider: SiteProvider,
  lookup = false,
): string | null {
  if (failure.status === null) return null;
  const name = i18nT(providerNames[provider]);
  const original = failure.message
    ? i18nT('deploy.original_text', {
        value0: name,
        value1: failure.message,
      })
    : '';
  const codes = failure.code?.split(',') ?? [];
  if (provider === 'cloudflare' && codes.some((code) => code === '7000' || code === '7003'))
    return i18nT('deploy.cloudflare_cannot_find_this', { value0: original });
  if (!tokenRejected.has(failure.status)) return null;
  if (lookup) return i18nT('deploy.token_is_invalid_or');
  return i18nT('deploy.this_token_is_not', { value0: name, value1: original });
}
