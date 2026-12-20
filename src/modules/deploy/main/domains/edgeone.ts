import { t as i18nT } from '../../../../core/protocol/i18n';
import type { Credential } from '../credentials';
import { edgeoneCall, edgeoneProviders, type EdgeOneSite } from '../adapters/edgeone';
import { certify } from './edgeone-certificate';
import type { DomainAdapter, PlatformBinding } from './types';

type EdgeOne = Credential<'edgeone'>;

interface PagesDomain {
  Type?: string;
  Domain?: string;
  Status?: string;
  Cname?: string;
  ZoneId?: string;
  OwnershipVerification?: {
    DnsVerification?: { RecordType?: string; Subdomain?: string; RecordValue?: string } | null;
  } | null;
}

const manualCertificate = 'deploy.edgeone_will_not_automatically';

const keyedCertificate = 'deploy.you_filled_in_the';

const certificateText = (credential: EdgeOne) =>
  i18nT(credential.certificateKey ? keyedCertificate : manualCertificate);

const recordsLater = 'deploy.it_takes_a_few';

function binding(
  site: EdgeOneSite,
  credential: EdgeOne,
  row: PagesDomain & { Domain: string },
): PlatformBinding {
  const certificate = certificateText(credential);
  const key = credential.certificateKey;
  const proof = row.OwnershipVerification?.DnsVerification;
  const ready = row.Status?.toLowerCase() === 'online';
  const cname = row.Cname ? [{ type: 'CNAME', name: row.Domain, value: row.Cname }] : [];
  const records =
    ready || !proof?.RecordValue
      ? cname
      : [
          {
            type: proof.RecordType ?? 'TXT',
            name: proof.Subdomain ?? row.Domain,
            value: proof.RecordValue,
          },
          ...cname,
        ];

  return {
    domain: row.Domain,
    ready,
    records,
    certificate,
    ...(row.ZoneId && { zone: row.ZoneId }),
    ...(key && {
      certify: (signal: AbortSignal) =>
        certify(edgeoneProviders[site], key, row.ZoneId, row.Domain, signal),
    }),
    note: ready
      ? i18nT('deploy.edgeone_has_already_accessed', {
          value0: cname.length ? i18nT('deploy.please_confirm_that_the') : '',
        })
      : records.length
        ? i18nT('deploy.please_add_the_following', { value0: certificate })
        : i18nT('deploy.edgeone_has_accepted_the', {
            value0: i18nT(recordsLater),
            value1: certificate,
          }),
  };
}

async function rows(
  site: EdgeOneSite,
  credential: EdgeOne,
  projectId: string,
  signal: AbortSignal,
  domain?: string,
) {
  const result = await edgeoneCall<{ PagesDomains?: PagesDomain[] }>(
    site,
    credential,
    'domains',
    'DescribePagesZoneCustomDomains',
    { ProjectId: projectId, ...(domain && { CustomDomains: [{ Domain: domain }] }) },
    signal,
  );
  return (result.PagesDomains ?? []).filter(
    (row): row is PagesDomain & { Domain: string } =>
      Boolean(row.Domain) && row.Type !== 'Preset' && (!domain || row.Domain === domain),
  );
}

interface PagesProject {
  ProjectId?: string;
  Name?: string;
  Area?: string;
  CustomDomains?: { Domain?: string }[] | null;
}

async function projects(site: EdgeOneSite, credential: EdgeOne, signal: AbortSignal) {
  const found: PagesProject[] = [];
  for (let offset = 0; offset < 500; offset += 100) {
    const result = await edgeoneCall<{ Projects?: PagesProject[]; TotalCount?: number }>(
      site,
      credential,
      'check',
      'DescribePagesProjects',
      { Offset: offset, Limit: 100, OrderBy: 'CreatedOn' },
      signal,
    );
    const batch = result.Projects ?? [];
    found.push(...batch);
    if (batch.length < 100 || found.length >= (result.TotalCount ?? 0)) break;
  }
  return found;
}

const edgeoneDomainAdapter = (site: EdgeOneSite): DomainAdapter<EdgeOne> => ({
  async bind(credential, deployed, domain, signal) {
    await edgeoneCall(
      site,
      credential,
      'bind',
      'CreatePagesZoneCustomDomain',
      { ProjectId: deployed.projectRef, Domain: domain },
      signal,
    );
    const [row] = await rows(site, credential, deployed.projectRef, signal, domain);
    return row
      ? binding(site, credential, row)
      : {
          domain,
          ready: false,
          records: [],
          note: i18nT('deploy.edgeone_has_accepted_the', {
            value0: recordsLater,
            value1: certificateText(credential),
          }),
        };
  },

  async bindings(credential, deployed, signal) {
    return (await rows(site, credential, deployed.projectRef, signal)).map((row) =>
      binding(site, credential, row),
    );
  },

  async owner(credential, deployed, domain, signal) {
    const all = await projects(site, credential, signal);
    const matching = all.filter((project) =>
      (project.CustomDomains ?? []).some((entry) => entry.Domain === domain),
    );
    const other = matching.find((project) => project.ProjectId !== deployed.projectRef);
    const self = all.find((project) => project.ProjectId === deployed.projectRef);
    return {
      here: matching.some((project) => project.ProjectId === deployed.projectRef),
      elsewhere: other
        ? i18nT('deploy.edgeone_project', {
            value0: other.Name ?? other.ProjectId ?? i18nT('deploy.unknown'),
          })
        : null,
      mainland: (self?.Area ?? credential.area) !== 'overseas',
    };
  },

  pointsHere: (answer) =>
    answer.type === 'CNAME' && /edgeone|(^|\.)dnso?e\d*\.com$/.test(answer.value),
});

export const edgeoneDomains = edgeoneDomainAdapter('global');
export const edgeoneChinaDomains = edgeoneDomainAdapter('china');
