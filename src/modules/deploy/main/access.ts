import { t as i18nT } from '../../../core/protocol/i18n';
import { hostPorts } from '../../../core/ports';
import type { SiteAccess, SiteProvider } from '../contract';
import { plainNetwork } from './errors';
import { deadline, wait } from './http';

export type AccessHint = Omit<SiteAccess, 'checkedAt'>;

export interface Probe {
  kind: 'public' | 'restricted' | 'unchecked';
  status: number | null;
  detail: string;
}

const loginHosts = /(^|\.)(vercel\.com|netlify\.com|cloudflareaccess\.com)$/i;
const loginPath = /\/(sso-api|login|signin|sign-in|oauth|auth)\b/i;
const MAX_HOPS = 5;

function reason(error: unknown) {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    return i18nT('deploy.timeout');
  const message = error instanceof Error ? error.message : String(error);
  if (/redirect/i.test(message)) return i18nT('deploy.the_url_will_jump');
  return plainNetwork(message);
}

async function once(url: string, signal: AbortSignal): Promise<Probe & { retry: boolean }> {
  let current = new URL(url);
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    let response: Response;
    try {
      response = await hostPorts().network.fetch(current.href, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
        headers: { Accept: 'text/html,*/*' },
        signal: deadline(signal, 15_000),
      });
    } catch (error) {
      signal.throwIfAborted();
      return { kind: 'unchecked', status: null, detail: reason(error), retry: false };
    }
    void response.body?.cancel().catch(() => {});
    const { status } = response;
    if (status >= 300 && status < 400) {
      const location = response.headers.get('location');
      if (!location)
        return {
          kind: 'unchecked',
          status,
          detail: i18nT('deploy.returns_but_no_jump', {
            value0: status,
          }),
          retry: false,
        };
      const next = new URL(location, current);
      if (
        loginHosts.test(next.hostname) ||
        (next.host !== current.host && loginPath.test(next.pathname))
      )
        return {
          kind: 'restricted',
          status,
          detail: i18nT('deploy.jump_to_login', { value0: next.host }),
          retry: false,
        };
      current = next;
      continue;
    }
    if (status === 0 || response.type === 'opaqueredirect')
      return {
        kind: 'unchecked',
        status: null,
        detail: i18nT('deploy.can_t_read_the'),
        retry: false,
      };
    if (status >= 200 && status < 300)
      return {
        kind: 'public',
        status,
        detail: i18nT('deploy.return', { value0: status }),
        retry: false,
      };
    if (status === 401 || status === 403)
      return {
        kind: 'restricted',
        status,
        detail: i18nT('deploy.return', { value0: status }),
        retry: false,
      };
    return {
      kind: 'unchecked',
      status,
      detail: i18nT('deploy.return', { value0: status }),
      retry: status === 404 || status === 429 || status >= 500,
    };
  }
  return {
    kind: 'unchecked',
    status: null,
    detail: i18nT('deploy.too_many_jumps'),
    retry: false,
  };
}

export async function probe(
  url: string,
  signal: AbortSignal,
  { attempts = 3, waitMs = 3_000 }: { attempts?: number; waitMs?: number } = {},
): Promise<Probe> {
  try {
    new URL(url);
  } catch {
    return { kind: 'unchecked', status: null, detail: i18nT('deploy.invalid_url') };
  }
  let last: Probe & { retry: boolean } = {
    kind: 'unchecked',
    status: null,
    detail: i18nT('deploy.no_check'),
    retry: false,
  };
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await wait(waitMs, signal);
    last = await once(url, signal);
    if (!last.retry) break;
  }
  const { retry: _retry, ...result } = last;
  return result;
}

function restrictedNote(provider: SiteProvider, seen: Probe) {
  switch (provider) {
    case 'netlify':
      return i18nT('deploy.if_you_are_not_3', { value0: seen.detail });
    case 'vercel':
      return i18nT('deploy.if_you_are_not_2', { value0: seen.detail });
    case 'cloudflare':
      return i18nT('deploy.if_you_are_not_4', { value0: seen.detail });
    default:
      return i18nT('deploy.if_you_are_not', { value0: seen.detail });
  }
}

export async function siteAccessAfterDeploy(
  provider: SiteProvider,
  url: string,
  hint: AccessHint | undefined,
  signal: AbortSignal,
  waitMs?: number,
): Promise<SiteAccess> {
  const checkedAt = new Date().toISOString();
  const checkable = !hint || hint.kind === 'public' || hint.kind === 'preview';
  if (hint && !checkable) return { ...hint, checkedAt };
  if (!url)
    return {
      kind: 'unchecked',
      note: i18nT('deploy.the_platform_has_no'),
      checked: false,
      checkedAt,
    };
  const seen = await probe(url, signal, { waitMs });
  if (hint?.kind === 'preview' && seen.kind !== 'public')
    return { ...hint, checked: seen.kind === 'restricted', checkedAt };
  if (seen.kind === 'public')
    return {
      kind: 'public',
      note: i18nT('deploy.this_url_has_been'),
      checked: true,
      checkedAt,
    };
  if (seen.kind === 'restricted')
    return { kind: 'restricted', note: restrictedNote(provider, seen), checked: true, checkedAt };
  if (hint)
    return {
      kind: 'public',
      note: i18nT('deploy.this_computer_failed_to', { value0: hint.note, value1: seen.detail }),
      checked: false,
      checkedAt,
    };
  return {
    kind: 'unchecked',
    note: i18nT('deploy.this_computer_cannot_open', { value0: seen.detail }),
    checked: false,
    checkedAt,
  };
}
