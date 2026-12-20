import { t as i18nT } from '../../../../core/protocol/i18n';
import type { Credential } from '../credentials';
import { DeployError, localFailure } from '../errors';
import { json } from '../http';
import {
  cloudflareApi,
  cloudflareBase,
  readCloudflareError,
  unwrapCloudflare,
  type CloudflareEnvelope,
} from '../adapters/cloudflare';
import { deepestZone, recordAnswers, type DomainAdapter } from './types';

type Cloudflare = Credential<'cloudflare'>;

interface CloudflareZone {
  id: string;
  name: string;
  status: string;
}

interface WorkerDomain {
  hostname: string;
  service?: string;
  enabled?: boolean;
}

const zoneRead = 'deploy.region_region_read';
const routesEdit = 'deploy.area_workers_routing_edit';
const dnsRead = 'deploy.zone_dns_read';

async function accountZones(credential: Cloudflare, signal: AbortSignal) {
  const envelope = await json<CloudflareEnvelope<CloudflareZone[]>>(
    { provider: 'cloudflare', stage: 'zones', signal },
    `${cloudflareBase}/zones?account.id=${encodeURIComponent(credential.accountId)}&per_page=50`,
    { headers: { Authorization: `Bearer ${credential.apiToken}` } },
    readCloudflareError,
  );
  return unwrapCloudflare(envelope, 'zones');
}

function denied(error: unknown, permission: string) {
  if (
    error instanceof DeployError &&
    (error.failure.status === 403 || error.failure.code?.split(',').includes('10000'))
  )
    return localFailure(
      error.failure.stage,
      i18nT('deploy.cloudflare_denied_this_operation', {
        value0: error.failure.message,
        value1: permission,
      }),
      'cloudflare',
    );
  return error;
}

export const cloudflareDomains: DomainAdapter<Cloudflare> = {
  async zones(credential, signal) {
    const zones = await accountZones(credential, signal).catch((error: unknown) => {
      throw denied(error, i18nT(zoneRead));
    });
    return zones.map((zone) => ({
      name: zone.name,
      dnsHere: true,
      active: zone.status === 'active',
    }));
  },

  async bind(credential, site, domain, signal) {
    const zones = await accountZones(credential, signal).catch((error: unknown) => {
      throw denied(error, i18nT(zoneRead));
    });
    const zone = deepestZone(domain, zones);
    if (!zone)
      throw localFailure(
        'bind',
        i18nT('deploy.is_not_in_this', { value0: domain, value1: i18nT(zoneRead) }),
        'cloudflare',
      );
    if (zone.status !== 'active')
      throw localFailure(
        'bind',
        i18nT('deploy.on_cloudflare_has_not', { value0: zone.name, value1: zone.status }),
        'cloudflare',
      );
    await cloudflareApi(
      credential,
      'bind',
      '/workers/domains',
      {
        method: 'PUT',
        body: JSON.stringify({ hostname: domain, service: site.projectRef, zone_id: zone.id }),
      },
      signal,
    ).catch((error: unknown) => {
      throw denied(error, routesEdit);
    });
    return {
      domain,
      ready: true,
      records: [],
      note: i18nT('deploy.cloudflare_has_automatically_added', { value0: zone.name }),
    };
  },

  async owner(credential, site, domain, signal) {
    const domains = await cloudflareApi<WorkerDomain[]>(
      credential,
      'check',
      `/workers/domains?hostname=${encodeURIComponent(domain)}`,
      {},
      signal,
    );
    const matching = domains.filter((entry) => entry.hostname === domain);
    const other = matching.find((entry) => entry.service !== site.projectRef);
    return {
      here: matching.some((entry) => entry.service === site.projectRef),
      elsewhere: other ? `Cloudflare Worker「${other.service ?? i18nT('deploy.unknown')}」` : null,
    };
  },

  pointsHere: () => false,

  async dnsRecords(credential, _site, domain, signal) {
    const zones = await accountZones(credential, signal).catch((error: unknown) => {
      throw denied(error, i18nT(zoneRead));
    });
    const zone = deepestZone(domain, zones);
    if (!zone) return null;
    const records = await json<CloudflareEnvelope<{ type: string; content: string }[]>>(
      { provider: 'cloudflare', stage: 'check', signal },
      `${cloudflareBase}/zones/${encodeURIComponent(zone.id)}/dns_records?name=${encodeURIComponent(domain)}&per_page=100`,
      { headers: { Authorization: `Bearer ${credential.apiToken}` } },
      readCloudflareError,
    )
      .then((envelope) => unwrapCloudflare(envelope, 'check'))
      .catch((error: unknown) => {
        throw denied(error, i18nT(dnsRead));
      });
    return recordAnswers(records.map(({ type, content }) => ({ type, value: content })));
  },

  async bindings(credential, site, signal) {
    const domains = await cloudflareApi<WorkerDomain[]>(
      credential,
      'domains',
      `/workers/domains?service=${encodeURIComponent(site.projectRef)}`,
      {},
      signal,
    );
    return domains.map((domain) => ({
      domain: domain.hostname,
      ready: domain.enabled !== false,
      records: [],
      note:
        domain.enabled === false
          ? i18nT('deploy.binding_for_this_domain')
          : i18nT('deploy.cloudflare_automatically_manages_the'),
    }));
  },
};
