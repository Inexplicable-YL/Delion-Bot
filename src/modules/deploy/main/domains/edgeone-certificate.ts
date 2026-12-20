import { t as i18nT } from '../../../../core/protocol/i18n';
import { certificateActions, type EdgeOneProvider, type PermissionGap } from '../../contract';
import { teoCall, teoKeyRejected, teoUnauthorized, type TeoKey } from '../adapters/teo';
import { DeployError, plainNetwork, unsent, type DeployFailure } from '../errors';

const byHand = 'deploy.you_can_also_apply';

interface HostCertificate {
  Host?: string;
  Mode?: string;
  HostCertInfo?: { List?: { Status?: string }[] | null } | null;
}

const unreachable = (failure: DeployFailure) =>
  unsent(failure)
    ? i18nT('deploy.nisyro_s_request_failed', { value0: plainNetwork(failure.message) })
    : i18nT('deploy.unable_to_connect_to', { value0: plainNetwork(failure.message) });

const applied = new Map<string, number>();

const RETRY_MS = 30 * 60_000;

async function hostCertificate(
  provider: EdgeOneProvider,
  key: TeoKey,
  zone: string,
  domain: string,
  signal: AbortSignal,
) {
  const result = await teoCall<{ HostCertificates?: HostCertificate[] }>(
    provider,
    key,
    'certificate',
    'DescribeHostCertificates',
    { ZoneId: zone, Filters: [{ Name: 'host', Values: [domain] }], Offset: 0, Limit: 10 },
    signal,
  );
  return (result.HostCertificates ?? []).find((entry) => entry.Host === domain) ?? null;
}

function explain(error: unknown, action: string, zone: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!(error instanceof DeployError))
    return i18nT('deploy.failed_to_connect_to', {
      value0: plainNetwork(error instanceof Error ? error.message : String(error)),
      value1: i18nT(byHand),
    });
  const { code, message, status } = error.failure;
  if (status === null) return `${unreachable(error.failure)}${i18nT(byHand)}`;
  if (teoKeyRejected(code))
    return i18nT('deploy.tencent_cloud_does_not', { value0: code, value1: i18nT(byHand) });
  if (teoUnauthorized(code))
    return i18nT('deploy.tencent_cloud_api_key_3', {
      value0: code,
      value1: action,
      value2: zone,
      value3: i18nT(byHand),
    });
  if (/ZoneNotFound|ResourceNotFound|InvalidZone/i.test(code ?? ''))
    return i18nT('deploy.the_edgeone_site_cannot', {
      value0: zone,
      value1: code,
      value2: i18nT(byHand),
    });
  return i18nT('deploy.tencent_cloud_did_not', {
    value0: message,
    value1: code ? `（${code}）` : '',
    value2: i18nT(byHand),
  });
}

const status: Record<string, string> = {
  deployed: 'deploy.the_certificate_has_been',
  processing: 'deploy.the_certificate_has_been_2',
  applying: 'deploy.edgeone_is_automatically_verifying',
};

export async function certify(
  provider: EdgeOneProvider,
  key: TeoKey,
  zone: string | undefined,
  domain: string,
  signal: AbortSignal,
  now = () => Date.now(),
): Promise<string> {
  if (!zone) return i18nT('deploy.the_edgeone_site_id', { value0: domain, value1: i18nT(byHand) });
  let current: HostCertificate | null;
  try {
    current = await hostCertificate(provider, key, zone, domain, signal);
  } catch (error) {
    return explain(error, 'teo:DescribeHostCertificates', zone, signal);
  }
  const mode = current?.Mode ?? 'disable';
  const state = current?.HostCertInfo?.List?.[0]?.Status ?? '';
  if (mode === 'sslcert') return i18nT('deploy.on_edgeone_uses_the', { value0: domain });
  const attempt = `${provider}:${zone}:${domain}`;
  const last = applied.get(attempt);
  const failed = state === 'failed' || state === 'issued';
  if (mode.startsWith('eofreecert') && !failed)
    return i18nT('deploy.you_have_applied_for', {
      value0: i18nT(
        status[state] ?? status.applying ?? 'deploy.edgeone_is_automatically_verifying',
      ),
    });
  if (last !== undefined && now() - last < RETRY_MS)
    return failed
      ? i18nT('deploy.edgeone_s_application_for', { value0: i18nT(byHand) })
      : i18nT('deploy.you_have_applied_for', {
          value0: i18nT(status.applying ?? 'deploy.edgeone_is_automatically_verifying'),
        });
  try {
    await teoCall(
      provider,
      key,
      'certificate',
      'ModifyHostsCertificate',
      { ZoneId: zone, Hosts: [domain], Mode: 'eofreecert' },
      signal,
    );
  } catch (error) {
    return explain(error, 'teo:ModifyHostsCertificate', zone, signal);
  }
  applied.set(attempt, now());
  return i18nT('deploy.has_used_your_tencent', {
    value0: failed ? i18nT('deploy.the_last_application_was') : '',
    value1: domain,
    value2: zone,
    value3: i18nT(status.applying ?? 'deploy.edgeone_is_automatically_verifying'),
  });
}

export async function checkCertificateKey(
  provider: EdgeOneProvider,
  key: TeoKey,
  zones: string[],
  signal: AbortSignal,
): Promise<PermissionGap[]> {
  try {
    await teoCall(provider, key, 'permissions', 'DescribeZones', { Offset: 0, Limit: 1 }, signal);
  } catch (error) {
    if (!(error instanceof DeployError)) throw error;
    if (error.failure.status === null)
      throw new DeployError({
        ...error.failure,
        message: i18nT('deploy.unable_to_verify_this', {
          value0: unreachable(error.failure),
        }),
      });
    if (teoKeyRejected(error.failure.code))
      throw new DeployError({
        ...error.failure,
        message: i18nT('deploy.tencent_cloud_does_not_2', { value0: error.failure.code }),
      });
  }
  const gaps: PermissionGap[] = [];
  for (const zone of new Set(zones)) {
    try {
      await teoCall(
        provider,
        key,
        'permissions',
        'DescribeHostCertificates',
        { ZoneId: zone, Offset: 0, Limit: 1 },
        signal,
      );
    } catch (error) {
      if (!(error instanceof DeployError)) throw error;
      if (error.failure.status === null)
        throw new DeployError({
          ...error.failure,
          message: i18nT('deploy.failed_to_verify_whether', {
            value0: zone,
            value1: unreachable(error.failure),
          }),
        });
      if (!teoUnauthorized(error.failure.code)) continue;
      gaps.push({
        name: i18nT('deploy.teo_describehostcertificates_site', {
          value0: zone,
        }),
        need: i18nT('deploy.when_automatically_applying_for'),
        why: i18nT('deploy.the_certificate_of_site', {
          value0: zone,
          value1: certificateActions.join(i18nT('deploy.and')),
        }),
        required: false,
      });
    }
  }
  return gaps;
}
