import { t as i18nT } from '../../../../core/protocol/i18n';
import type { Credential } from '../credentials';
import { json, send } from '../http';
import {
  netlifyBase,
  netlifyEndpoint,
  netlifyHeaders,
  readNetlifyError,
} from '../adapters/netlify';
import {
  apexOf,
  coveredBy,
  deepestZone,
  recordAnswers,
  type DomainAdapter,
  type PlatformBinding,
} from './types';

type Netlify = Credential<'netlify'>;

interface NetlifySite {
  id?: string;
  name: string;
  custom_domain?: string | null;
  domain_aliases?: string[] | null;
}

interface DnsZone {
  id?: string;
  name: string;
}

interface DnsZoneRecord {
  hostname: string;
  type: string;
  value: string;
}

const site = (credential: Netlify, ref: string, signal: AbortSignal) =>
  json<NetlifySite>(
    netlifyEndpoint('domains', signal),
    `${netlifyBase}/sites/${encodeURIComponent(ref)}`,
    { headers: netlifyHeaders(credential) },
    readNetlifyError,
  );

const dnsZones = (credential: Netlify, signal: AbortSignal) =>
  json<DnsZone[]>(
    netlifyEndpoint('zones', signal),
    `${netlifyBase}/dns_zones`,
    { headers: netlifyHeaders(credential) },
    readNetlifyError,
  ).then((zones) => zones ?? []);

function binding(domain: string, name: string, zones: DnsZone[]): PlatformBinding {
  if (zones.some((zone) => coveredBy(domain, zone.name)))
    return {
      domain,
      ready: true,
      records: [],
      note: i18nT('deploy.the_domain_name_is'),
    };
  const apex = apexOf(domain) === domain;
  return {
    domain,
    ready: true,
    records: [
      apex
        ? { type: 'A', name: domain, value: '75.2.60.5' }
        : { type: 'CNAME', name: domain, value: `${name}.netlify.app` },
    ],

    note: i18nT('deploy.please_add_this_record', {
      value0: apex ? i18nT('deploy.when_alias_or_aname') : '',
    }),
  };
}

async function allSites(credential: Netlify, signal: AbortSignal) {
  const found: NetlifySite[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await json<NetlifySite[]>(
      netlifyEndpoint('check', signal),
      `${netlifyBase}/sites?filter=all&per_page=100&page=${page}`,
      { headers: netlifyHeaders(credential) },
      readNetlifyError,
    );
    found.push(...(batch ?? []));
    if ((batch?.length ?? 0) < 100) break;
  }
  return found;
}

export const netlifyDomains: DomainAdapter<Netlify> = {
  async zones(credential, signal) {
    return (await dnsZones(credential, signal)).map((zone) => ({
      name: zone.name,
      dnsHere: true,
      active: true,
    }));
  },

  async bind(credential, deployed, domain, signal) {
    const current = await site(credential, deployed.projectRef, signal);
    const aliases = current.domain_aliases ?? [];
    if (current.custom_domain !== domain && !aliases.includes(domain))
      await send(
        netlifyEndpoint('bind', signal),
        `${netlifyBase}/sites/${encodeURIComponent(deployed.projectRef)}`,
        {
          method: 'PATCH',
          headers: netlifyHeaders(credential, { 'Content-Type': 'application/json' }),
          body: JSON.stringify(
            current.custom_domain
              ? { domain_aliases: [...aliases, domain] }
              : { custom_domain: domain },
          ),
        },
        readNetlifyError,
      );
    const zones = await dnsZones(credential, signal);
    if (zones.some((zone) => coveredBy(domain, zone.name)))
      await send(
        netlifyEndpoint('dns', signal),
        `${netlifyBase}/sites/${encodeURIComponent(deployed.projectRef)}/dns`,
        { method: 'PUT', headers: netlifyHeaders(credential) },
        readNetlifyError,
      );
    return binding(domain, current.name, zones);
  },

  async owner(credential, deployed, domain, signal) {
    const matching = (await allSites(credential, signal)).filter(
      (candidate) =>
        candidate.custom_domain === domain || (candidate.domain_aliases ?? []).includes(domain),
    );
    const other = matching.find((candidate) => candidate.id !== deployed.projectRef);
    return {
      here: matching.some((candidate) => candidate.id === deployed.projectRef),
      elsewhere: other ? i18nT('deploy.netlify_website', { value0: other.name }) : null,
    };
  },

  pointsHere: (answer) =>
    answer.type === 'CNAME'
      ? /\.netlify\.(app|com)$/.test(answer.value)
      : answer.value === '75.2.60.5',

  async dnsRecords(credential, _deployed, domain, signal) {
    const zone = deepestZone(domain, await dnsZones(credential, signal));
    if (!zone?.id) return null;
    const records = await json<DnsZoneRecord[]>(
      netlifyEndpoint('zones', signal),
      `${netlifyBase}/dns_zones/${encodeURIComponent(zone.id)}/dns_records`,
      { headers: netlifyHeaders(credential) },
      readNetlifyError,
    );
    return recordAnswers(
      (records ?? []).filter(
        (record) => record.hostname.replace(/\.$/, '').toLowerCase() === domain,
      ),
    );
  },

  async bindings(credential, deployed, signal) {
    const [current, zones] = await Promise.all([
      site(credential, deployed.projectRef, signal),
      dnsZones(credential, signal),
    ]);
    return [current.custom_domain, ...(current.domain_aliases ?? [])]
      .filter((domain): domain is string => Boolean(domain))
      .map((domain) => binding(domain, current.name, zones));
  },
};
