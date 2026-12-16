import type { SiteProvider } from '../contract';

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
    (message.startsWith('net::ERR_') && !/^net::ERR_(CERT|SSL)_/.test(message));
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
