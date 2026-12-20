import { t as i18nT } from '../../../../core/protocol/i18n';
import { randomBytes } from 'node:crypto';
import {
  composeDomain,
  domainName,
  isEdgeOne,
  providerNames,
  siteTitle,
  takesOtherApex,
  type DeployedSite,
  type DomainBinding,
  type DomainCheck,
  type DomainChoice,
  type DomainOptions,
  type DomainTarget,
  type EdgeOneProvider,
  type SiteProvider,
  type TakenDomain,
} from '../../contract';
import { probe } from '../access';
import { credentialFor, credentialStatus, type Credential } from '../credentials';
import { DeployError, localFailure } from '../errors';
import {
  clearPendingDomain,
  findSite,
  getSite,
  listSites,
  setCustomDomain,
  setPendingDomain,
  setPendingDomains,
} from '../registry';
import { cloudflareDomains } from './cloudflare';
import { lookupAddresses, lookupName, type Answer } from './dns';
import { edgeoneChinaDomains, edgeoneDomains } from './edgeone';
import { likelyFilable, tldOf } from './filing';
import { netlifyDomains } from './netlify';
import { inBindingOrder } from './order';
import type { DomainAdapter, PlatformBinding, Zone } from './types';
import { vercelDomains } from './vercel';

const adapters: { [P in SiteProvider]: DomainAdapter<Credential<P>> } = {
  cloudflare: cloudflareDomains,
  netlify: netlifyDomains,
  vercel: vercelDomains,
  edgeone: edgeoneDomains,
  'edgeone-china': edgeoneChinaDomains,
};

const listers = ['cloudflare', 'netlify', 'vercel'] as const;

const adapterFor = (provider: SiteProvider) => adapters[provider] as DomainAdapter<Credential>;

const filingRule = 'deploy.when_the_acceleration_area';

const rules: Record<SiteProvider, string[]> = {
  cloudflare: ['deploy.cloudflare_workers_can_only', 'deploy.the_hostname_to_be'],

  netlify: ['deploy.the_dns_of_the', 'deploy.the_original_netlify_app'],

  vercel: ['deploy.the_dns_of_the_2', 'deploy.when_this_vercel_project'],

  edgeone: ['deploy.the_token_of_edgeone', 'deploy.after_binding_the_record', filingRule],

  'edgeone-china': ['deploy.the_token_of_edgeone', 'deploy.after_binding_the_record', filingRule],
};

const same = (a: Answer[], b: Answer[]) =>
  a.length === b.length && a.every((answer) => b.some((other) => other.value === answer.value));

const shown = (answers: Answer[]) =>
  answers.map((answer) => `${answer.type} ${answer.value}`).join('、');

async function publicDns(binding: PlatformBinding, signal: AbortSignal) {
  const { domain } = binding;
  const wanted = binding.records.find(
    (record) =>
      record.type.toUpperCase() === 'CNAME' &&
      (record.name === domain || domain.startsWith(`${record.name}.`)),
  );
  if (!wanted) return '';
  const target = wanted.value.replace(/\.$/, '').toLowerCase();
  const [answers, expected] = await Promise.all([
    lookupName(domain, signal).catch(() => null),
    lookupAddresses(target, signal).catch(() => []),
  ]);
  if (!answers) return '';
  if (!answers.length) return i18nT('deploy.the_resolution_of_cannot', { value0: domain });
  if (answers.some((answer) => answer.type === 'CNAME' && answer.value === target))
    return i18nT('deploy.already_points_to_in', {
      value0: domain,
      value1: target,
    });
  if (answers.some((answer) => answer.type === 'CNAME'))
    return i18nT('deploy.in_public_dns_now', {
      value0: domain,
      value1: shown(answers),
      value2: target,
    });
  if (answers.some((answer) => expected.some((address) => address.value === answer.value)))
    return i18nT('deploy.in_the_public_dns', {
      value0: domain,
      value1: target,
      value2: shown(answers),
    });
  return i18nT('deploy.in_the_public_dns_2', {
    value0: domain,
    value1: shown(answers),
    value2: target,
  });
}

async function settle(binding: PlatformBinding, signal: AbortSignal): Promise<DomainBinding> {
  const { domain, records } = binding;
  if (binding.failed) return { domain, state: 'failed', records, note: binding.note };
  const note = `${binding.note}${await publicDns(binding, signal)}`;
  if (!binding.ready) return { domain, state: 'pending', records, note };
  const seen = await probe(`https://${domain}/`, signal, { attempts: 1 });
  if (seen.kind === 'public')
    return {
      domain,
      state: 'active',
      records: [],
      note: i18nT('deploy.https_has_been_opened', { value0: domain }),
    };
  if (seen.kind === 'restricted')
    return {
      domain,
      state: 'active',
      records: [],
      note: i18nT('deploy.the_domain_name_has', { value0: seen.detail }),
    };
  const plain = await probe(`http://${domain}/`, signal, { attempts: 1 });
  if (plain.kind === 'public' || plain.kind === 'restricted') {
    const certified = binding.certify ? await binding.certify(signal) : null;
    return {
      domain,
      state: 'certificate',
      records: [],
      note: i18nT('deploy.the_parsing_has_taken', {
        value0: domain,
        value1: plain.detail,
        value2: seen.detail,
        value3: certified ?? binding.certificate ?? i18nT('deploy.the_certificate_is_usually'),
      }),
    };
  }
  return {
    domain,
    state: 'pending',
    records,
    note: i18nT('deploy.cannot_be_opened_yet', {
      value0: note,
      value1: seen.detail,
      value2: binding.certificate ?? '',
    }),
  };
}

const accepted = new Map<string, { at: number; seen: boolean; binding: DomainBinding }[]>();

function acceptedFor(siteId: string) {
  return (accepted.get(siteId) ?? []).filter((entry) => Date.now() - entry.at < 60 * 60_000);
}

export function pendingDomains(siteId: string) {
  const saved = (findSite(siteId)?.pendingDomains ?? []).map((entry) => entry.domain);
  const accepted = acceptedFor(siteId).map((entry) => entry.binding.domain);
  return [...new Set([...saved, ...accepted])];
}

export function takenDomains(siteId?: string): TakenDomain[] {
  return listSites()
    .filter((entry) => entry.id !== siteId)
    .flatMap((entry) => [
      ...(entry.customDomain
        ? [
            {
              domain: entry.customDomain,
              site: entry.name,
              provider: entry.provider,
              state: 'active' as const,
            },
          ]
        : []),
      ...pendingDomains(entry.id)
        .filter((domain) => domain !== entry.customDomain)
        .map((domain) => ({
          domain,
          site: entry.name,
          provider: entry.provider,
          state:
            entry.pendingDomains.find((item) => item.domain === domain)?.state ??
            ('pending' as const),
        })),
    ]);
}

function stillProcessing(site: DeployedSite, listed: DomainBinding[]) {
  const waiting = acceptedFor(site.id).flatMap((entry) => {
    const found = listed.find((binding) => binding.domain === entry.binding.domain);
    if (found) return found.state === 'pending' ? [{ ...entry, seen: true }] : [];
    return entry.seen ? [] : [entry];
  });
  accepted.set(site.id, waiting);
  return waiting
    .filter((entry) => !entry.seen)
    .map(({ binding }) => ({
      ...binding,
      state: 'pending' as const,
      note: i18nT('deploy.has_accepted_this_binding', {
        value0: i18nT(providerNames[site.provider]),
      }),
    }));
}

async function checked(site: DeployedSite, bindings: PlatformBinding[], signal: AbortSignal) {
  const listed = await Promise.all(bindings.map((binding) => settle(binding, signal)));
  const settled = [...listed, ...stillProcessing(site, listed)];
  const domains = inBindingOrder(
    settled.map(({ domain }) => domain),
    site.lastState.customDomains,
  );
  const active = new Set(
    settled.filter((binding) => binding.state === 'active').map(({ domain }) => domain),
  );
  setCustomDomain(site.id, domains.findLast((domain) => active.has(domain)) ?? null, domains);
  const waiting = settled.filter(
    (binding) => binding.state === 'pending' || binding.state === 'certificate',
  );
  setPendingDomains(
    site.id,
    waiting.map(({ domain, state }) => ({
      domain,
      state: state === 'certificate' ? 'certificate' : 'pending',
    })),
  );
  return settled;
}

function onlineSite(siteId: string) {
  const site = getSite(siteId);
  if (site.unpublishedAt)
    throw localFailure(
      'check',
      i18nT('deploy.the_website_has_been', { value0: siteTitle(site) }),
      site.provider,
    );
  return site;
}

export async function domainStatus(siteId: string, signal: AbortSignal) {
  const site = onlineSite(siteId);
  const bindings = await adapterFor(site.provider).bindings(
    credentialFor(site.provider),
    site,
    signal,
  );
  return checked(site, bindings, signal);
}

function choice(target: SiteProvider, listedBy: SiteProvider, zone: Zone): DomainChoice {
  const base = { domain: zone.name, listedBy, dnsHere: zone.dnsHere };
  const where = i18nT(providerNames[listedBy]);
  if (target === 'cloudflare') {
    if (listedBy !== 'cloudflare')
      return {
        ...base,
        binding: 'unsupported',
        note: i18nT('deploy.this_domain_name_is', { value0: where }),
      };
    return zone.active
      ? {
          ...base,
          binding: 'auto',
          note: i18nT('deploy.in_this_cloudflare_account'),
        }
      : {
          ...base,
          binding: 'unsupported',
          note: i18nT('deploy.it_has_not_yet'),
        };
  }
  if (listedBy === target && zone.dnsHere)
    return {
      ...base,
      binding: 'auto',
      note: i18nT('deploy.dns_is_in_and', { value0: where }),
    };
  return {
    ...base,
    binding: 'manual',
    note: zone.dnsHere
      ? i18nT('deploy.dns_is_at_where', {
          value0: where,
          value1: zone.active ? '' : i18nT('deploy.not_yet_effective'),
        })
      : i18nT('deploy.the_domain_name_is_2', { value0: where, value1: where }),
  };
}

const rank = { auto: 0, manual: 1, unsupported: 2 } as const;

const message = (error: unknown) =>
  error instanceof DeployError
    ? error.failure.message
    : error instanceof Error
      ? error.message
      : String(error);

async function listChoices(site: DeployedSite, signal: AbortSignal) {
  const configured = credentialStatus().configured;
  const sources = listers.filter((provider) => configured[provider]);
  const listed = await Promise.allSettled(
    sources.map((provider) => adapterFor(provider).zones!(credentialFor(provider), signal)),
  );
  const choices: DomainChoice[] = [];
  const lookupErrors: DomainOptions['lookupErrors'] = [];
  listed.forEach((result, index) => {
    const provider = sources[index]!;
    if (result.status === 'rejected') {
      lookupErrors.push({ provider, message: message(result.reason) });
      return;
    }
    if (provider === 'cloudflare' && result.value.length === 0)
      lookupErrors.push({
        provider,
        message: i18nT('deploy.the_domain_name_was'),
      });
    choices.push(...result.value.map((zone) => choice(site.provider, provider, zone)));
  });
  const unique = choices
    .toSorted((a, b) => rank[a.binding] - rank[b.binding])
    .filter(
      (item, index, list) => list.findIndex((other) => other.domain === item.domain) === index,
    );
  if (!lookupErrors.length) listings.set(site.id, { at: Date.now(), choices: unique });
  return { choices: unique, lookupErrors };
}

const listings = new Map<string, { at: number; choices: DomainChoice[] }>();

export function dnsPlan(site: DeployedSite, apex: string) {
  const entry = listings.get(site.id);
  if (!entry || Date.now() - entry.at > 30 * 60_000 || site.provider === 'cloudflare') return null;
  const picked = entry.choices.find((item) => item.domain === apex);
  if (picked?.binding === 'auto') return null;
  const where = picked?.dnsHere
    ? i18nT(providerNames[picked.listedBy])
    : i18nT('deploy.dns_service_provider');
  return i18nT('deploy.after_binding_the_parsing', {
    value0: where,
    value1: i18nT(providerNames[site.provider]),
  });
}

export async function domainOptions(siteId: string, signal: AbortSignal): Promise<DomainOptions> {
  const site = onlineSite(siteId);
  const [bound, { choices, lookupErrors }] = await Promise.all([
    domainStatus(siteId, signal),
    listChoices(site, signal),
  ]);
  return {
    bound,
    choices,
    taken: takenDomains(siteId),
    rules: rules[site.provider].map((rule) => i18nT(rule)),
    lookupErrors,
  };
}

async function resolveTarget(siteId: string, target: DomainTarget, signal: AbortSignal) {
  const site = onlineSite(siteId);
  const parsed = domainName.safeParse(composeDomain(target));
  if (!parsed.success)
    throw localFailure(
      'check',
      i18nT(parsed.error.issues[0]?.message ?? 'deploy.the_domain_name_format'),
      site.provider,
    );
  const { choices } = await listChoices(site, signal);
  const usable = choices.filter((item) => item.binding !== 'unsupported');
  const picked = choices.find((item) => item.domain === target.apex);
  if (picked?.binding === 'unsupported') throw localFailure('check', picked.note, site.provider);
  if (usable.length && !picked && !takesOtherApex(site.provider))
    throw localFailure(
      'check',
      i18nT('deploy.the_primary_domain_name_2', {
        value0: usable.map((item) => item.domain).join('、'),
      }),
      site.provider,
    );
  return { site, domain: parsed.data, listed: Boolean(picked) };
}

const checks = new Map<string, { at: number; check: DomainCheck }>();

export function recentCheck(siteId: string, domain: string) {
  const entry = checks.get(`${siteId}:${domain}`);
  return entry && Date.now() - entry.at < 10 * 60_000 ? entry.check : null;
}

type Conflict = DomainCheck['conflicts'][number];

function dnsNote(
  site: DeployedSite,
  domain: string,
  apex: string,
  answers: Answer[],
  wildcard: Answer[],
): Conflict | 'elsewhere' | null {
  if (!answers.length) return null;
  if (domain !== apex && same(answers, wildcard))
    return {
      blocking: false,
      message: i18nT('deploy.has_a_wildcard_record', {
        value0: apex,
        value1: apex,
        value2: domain,
        value3: shown(answers),
        value4: domain,
      }),
    };
  if (answers.some((answer) => adapterFor(site.provider).pointsHere(answer, site)))
    return {
      blocking: false,
      message: i18nT('deploy.has_resolved_to', {
        value0: domain,
        value1: i18nT(providerNames[site.provider]),
        value2: shown(answers),
      }),
    };
  return 'elsewhere';
}

function platformConflict(site: DeployedSite, domain: string, records: Answer[]): Conflict | null {
  const platform = i18nT(providerNames[site.provider]);
  if (!records.length) return null;
  if (records.some((answer) => adapterFor(site.provider).pointsHere(answer, site)))
    return {
      blocking: false,
      message: i18nT('deploy.in_the_dns_record', {
        value0: platform,
        value1: domain,
        value2: platform,
        value3: shown(records),
      }),
    };
  return {
    blocking: true,
    message: i18nT('deploy.already_has_a_dns', {
      value0: platform,
      value1: domain,
      value2: shown(records),
    }),
  };
}

function localConflict(
  site: DeployedSite,
  domain: string,
  answers: Answer[],
  unread: string | null,
): Conflict {
  const platform = i18nT(providerNames[site.provider]);
  const why = unread
    ? i18nT('deploy.unable_to_read_dns', {
        value0: platform,
        value1: unread,
      })
    : '';
  const action =
    site.provider === 'cloudflare'
      ? i18nT('deploy.please_confirm_that_you')
      : i18nT('deploy.modifying_the_resolution_will');

  return {
    blocking: false,
    ask: true,
    message: i18nT('deploy.public_dns_shows_that', {
      value0: domain,
      value1: shown(answers),
      value2: action,
      value3: why,
    }),
  };
}

async function platformRecords(site: DeployedSite, domain: string, signal: AbortSignal) {
  const adapter = adapterFor(site.provider);
  if (!adapter.dnsRecords) return { records: null, unread: null };
  try {
    return {
      records: await adapter.dnsRecords(credentialFor(site.provider), site, domain, signal),
      unread: null,
    };
  } catch (error) {
    return { records: null, unread: message(error) };
  }
}

export async function checkDomain(
  siteId: string,
  target: DomainTarget,
  signal: AbortSignal,
): Promise<DomainCheck> {
  const { site, domain, listed } = await resolveTarget(siteId, target, signal);
  const platform = i18nT(providerNames[site.provider]);
  const conflicts: DomainCheck['conflicts'] = [];
  const checked = [i18nT('deploy.websites_registered_in_nisyro')];
  const other = takenDomains(site.id).find((entry) => entry.domain === domain);
  if (other)
    conflicts.push({
      blocking: true,
      message:
        other.state === 'active'
          ? i18nT('deploy.is_already_the_custom', {
              value0: domain,
              value1: other.site,
              value2: i18nT(providerNames[other.provider]),
            })
          : i18nT('deploy.has_been_tied_to', {
              value0: domain,
              value1: other.site,
              value2: i18nT(providerNames[other.provider]),
            }),
    });
  const [owner, answers, wildcard] = await Promise.allSettled([
    adapterFor(site.provider).owner(credentialFor(site.provider), site, domain, signal),
    lookupName(domain, signal),
    domain === target.apex
      ? Promise.resolve([])
      : lookupName(`nisyro-${randomBytes(6).toString('hex')}.${target.apex}`, signal),
  ]);
  const here = owner.status === 'fulfilled' && owner.value.here;
  if (owner.status === 'fulfilled') {
    checked.push(i18nT('deploy.domain_name_bound_on', { value0: platform }));
    if (owner.value.here)
      conflicts.push({
        blocking: true,
        message: i18nT('deploy.is_already_bound_to', {
          value0: domain,
        }),
      });
    if (owner.value.elsewhere)
      conflicts.push({
        blocking: true,
        message: i18nT('deploy.is_already_tied_to', {
          value0: domain,
          value1: owner.value.elsewhere,
        }),
      });
  } else
    conflicts.push({
      blocking: false,
      message: i18nT('deploy.i_couldn_t_check', {
        value0: platform,
        value1: domain,
        value2: message(owner.reason),
      }),
    });
  const note =
    here || answers.status === 'rejected'
      ? null
      : dnsNote(
          site,
          domain,
          target.apex,
          answers.value,
          wildcard.status === 'fulfilled' ? wildcard.value : [],
        );
  if (answers.status === 'fulfilled') checked.push(i18nT('deploy.public_dns_queries'));
  if (!here && (note === 'elsewhere' || answers.status === 'rejected')) {
    const { records, unread } = await platformRecords(site, domain, signal);
    if (records) {
      checked.push(i18nT('deploy.dns_record_on', { value0: platform }));
      const found = platformConflict(site, domain, records);
      if (found) conflicts.push(found);
      else if (note === 'elsewhere' && answers.status === 'fulfilled')
        conflicts.push({
          blocking: false,
          message: i18nT('deploy.the_public_dns_query', {
            value0: domain,
            value1: shown(answers.value),
            value2: platform,
            value3: platform,
          }),
        });
    } else if (note === 'elsewhere' && answers.status === 'fulfilled')
      conflicts.push(localConflict(site, domain, answers.value, unread));
  } else if (note && note !== 'elsewhere') conflicts.push(note);
  if (answers.status === 'rejected')
    conflicts.push({
      blocking: false,
      message: i18nT('deploy.failed_to_check_the', {
        value0: domain,
        value1: message(answers.reason),
      }),
    });
  if (owner.status === 'fulfilled' && owner.value.mainland && !likelyFilable(domain))
    conflicts.unshift({
      blocking: false,
      ask: true,
      message: i18nT('deploy.the_suffix_of_may', { value0: domain, value1: tldOf(domain) }),
    });
  if (!listed)
    conflicts.push({
      blocking: false,
      message: isEdgeOne(site.provider)
        ? i18nT('deploy.is_the_manually_filled', { value0: target.apex })
        : i18nT('deploy.is_not_found_in', { value0: target.apex }),
    });
  const check = { domain, conflicts, checked };
  checks.set(`${site.id}:${domain}`, { at: Date.now(), check });
  return check;
}

export async function bindDomain(siteId: string, target: DomainTarget, signal: AbortSignal) {
  const check = await checkDomain(siteId, target, signal);
  const site = getSite(siteId);
  const blocking = check.conflicts.filter((conflict) => conflict.blocking);
  if (blocking.length)
    throw localFailure(
      'check',
      i18nT('deploy.no_binding', {
        value0: blocking.map((conflict) => conflict.message).join(' '),
      }),
      site.provider,
    );
  const binding = await adapterFor(site.provider).bind(
    credentialFor(site.provider),
    site,
    check.domain,
    signal,
  );
  const settled = await settle(binding, signal);
  if (settled.state !== 'failed') {
    const domains = new Set(site.lastState.customDomains);
    if (site.customDomain) domains.add(site.customDomain);
    domains.delete(check.domain);
    domains.add(check.domain);
    setCustomDomain(site.id, settled.state === 'active' ? check.domain : site.customDomain, [
      ...domains,
    ]);
  }
  if (settled.state === 'active') clearPendingDomain(site.id, check.domain);
  if (settled.state === 'pending' || settled.state === 'certificate')
    setPendingDomain(site.id, check.domain, settled.state);
  if (settled.state === 'pending')
    accepted.set(site.id, [
      ...acceptedFor(site.id).filter((entry) => entry.binding.domain !== settled.domain),
      { at: Date.now(), seen: false, binding: settled },
    ]);
  return { ...settled, check };
}

export async function certificateZones(provider: EdgeOneProvider, signal: AbortSignal) {
  const sites = listSites().filter((entry) => entry.provider === provider);
  const found = await Promise.allSettled(
    sites.map((entry) => adapterFor(provider).bindings(credentialFor(provider), entry, signal)),
  );
  return [
    ...new Set(
      found.flatMap((result) =>
        result.status === 'fulfilled'
          ? result.value.flatMap((binding) => (binding.zone ? [binding.zone] : []))
          : [],
      ),
    ),
  ];
}
