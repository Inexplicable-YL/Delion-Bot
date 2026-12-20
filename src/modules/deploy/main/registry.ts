import { t as i18nT } from '../../../core/protocol/i18n';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { emit, hostPorts } from '../../../core/ports';
import { toolError } from '../../../core/capabilities/domain-tools';
import {
  deployContract,
  siteProvider,
  siteSchema,
  siteStateSchema,
  type DeployedSite,
  type SiteProvider,
  type SiteState,
} from '../contract';

interface Row {
  id: string;
  provider: string;
  name: string;
  project_ref: string;
  url: string;
  custom_domain: string | null;
  pending_domains: string | null;
  workspace_dir: string;
  project_id: string | null;
  session_id: string | null;
  last_state: string;
  title: string | null;
  unpublished: string | null;
  created_at: string;
  updated_at: string;
}

const columns =
  'id, provider, name, project_ref, url, custom_domain, pending_domains, workspace_dir, project_id, session_id, last_state, title, unpublished, created_at, updated_at';

const database = () => hostPorts().database();

type PendingDomain = DeployedSite['pendingDomains'][number];

const pendingList = siteSchema.shape.pendingDomains;

function pending(raw: string | null): PendingDomain[] {
  if (!raw) return [];
  try {
    return pendingList.parse(JSON.parse(raw));
  } catch {
    return [];
  }
}

const stored = (list: PendingDomain[]) => (list.length ? JSON.stringify(list) : null);

const unpublishedSchema = z.object({
  at: z.iso.datetime(),
  domains: z.array(z.object({ hostname: z.string(), zoneId: z.string() })),
});

export type Unpublished = z.infer<typeof unpublishedSchema>;

function unpublished(raw: string | null): Unpublished | null {
  if (!raw) return null;
  try {
    return unpublishedSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

function site(row: Row): DeployedSite {
  const offline = unpublished(row.unpublished);
  return {
    id: row.id,
    provider: siteProvider.parse(row.provider),
    name: row.name,
    projectRef: row.project_ref,
    url: row.url,
    customDomain: row.custom_domain,
    pendingDomains: pending(row.pending_domains),
    workspaceDir: row.workspace_dir,
    projectId: row.project_id,
    sessionId: row.session_id,
    lastState: siteStateSchema.parse(JSON.parse(row.last_state)),
    title: row.title,
    unpublishedAt: offline?.at ?? null,
    unpublishedDomains: offline?.domains.map(({ hostname }) => hostname) ?? [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listSites(): DeployedSite[] {
  return (
    database()
      .prepare(`SELECT ${columns} FROM deployed_sites ORDER BY updated_at DESC, id`)
      .all() as Row[]
  ).map(site);
}

export function findSite(id: string): DeployedSite | null {
  const row = database().prepare(`SELECT ${columns} FROM deployed_sites WHERE id=?`).get(id) as
    Row | undefined;
  return row ? site(row) : null;
}

export function getSite(id: string): DeployedSite {
  const found = findSite(id);
  if (!found) throw toolError('NOT_FOUND', i18nT('deploy.the_website_with_id', { value0: id }));
  return found;
}

export function siteByRef(provider: SiteProvider, projectRef: string): DeployedSite | null {
  const row = database()
    .prepare(`SELECT ${columns} FROM deployed_sites WHERE provider=? AND project_ref=?`)
    .get(provider, projectRef) as Row | undefined;
  return row ? site(row) : null;
}

export function sitesByName(provider: SiteProvider, name: string): DeployedSite[] {
  return (
    database()
      .prepare(
        `SELECT ${columns} FROM deployed_sites WHERE provider=? AND name=? ORDER BY updated_at DESC, id`,
      )
      .all(provider, name) as Row[]
  ).map(site);
}

export interface Deployment {
  siteId?: string;
  provider: SiteProvider;
  name: string;
  projectRef: string;
  url: string;
  customDomain: string | null;
  workspaceDir: string;
  projectId: string | null;
  sessionId: string | null;
  state: SiteState;
}

export function recordDeployment(deployment: Deployment): DeployedSite {
  const now = new Date().toISOString();
  const db = database();
  const existing = deployment.siteId
    ? findSite(deployment.siteId)
    : siteByRef(deployment.provider, deployment.projectRef);
  const id = existing?.id ?? randomUUID();
  const state = JSON.stringify(siteStateSchema.parse(deployment.state));
  db.transaction(() => {
    if (existing)
      db.prepare(
        `UPDATE deployed_sites SET provider=?, name=?, project_ref=?, url=?, custom_domain=?, workspace_dir=?, project_id=?, session_id=?, last_state=?, updated_at=? WHERE id=?`,
      ).run(
        deployment.provider,
        deployment.name,
        deployment.projectRef,
        deployment.url,
        deployment.customDomain,
        deployment.workspaceDir,
        deployment.projectId,
        deployment.sessionId,
        state,
        now,
        id,
      );
    else
      db.prepare(
        `INSERT INTO deployed_sites (${columns}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        deployment.provider,
        deployment.name,
        deployment.projectRef,
        deployment.url,
        deployment.customDomain,
        null,
        deployment.workspaceDir,
        deployment.projectId,
        deployment.sessionId,
        state,
        null,
        null,
        now,
        now,
      );
  })();
  emit(deployContract, 'sites', undefined);
  return getSite(id);
}

export function setCustomDomain(id: string, domain: string | null, domains?: string[]): void {
  const site = findSite(id);
  if (!site) return;
  const saved = site.lastState.customDomains ?? [];
  const customDomains =
    domains ??
    (domain
      ? [...new Set([...saved, ...(site.customDomain ? [site.customDomain] : []), domain])]
      : saved.filter((name) => name !== site.customDomain));
  if (site.customDomain === domain && JSON.stringify(saved) === JSON.stringify(customDomains))
    return;
  database()
    .prepare('UPDATE deployed_sites SET custom_domain=?, last_state=? WHERE id=?')
    .run(domain, JSON.stringify({ ...site.lastState, customDomains }), id);
  emit(deployContract, 'sites', undefined);
}

export function setPendingDomains(id: string, list: PendingDomain[]): void {
  const saved = findSite(id);
  const next = list.filter(
    (entry, index) => list.findIndex((other) => other.domain === entry.domain) === index,
  );
  if (saved && stored(saved.pendingDomains) === stored(next)) return;
  database()
    .prepare('UPDATE deployed_sites SET pending_domains=? WHERE id=?')
    .run(stored(next), id);
  emit(deployContract, 'sites', undefined);
}

export function setPendingDomain(id: string, domain: string, state: PendingDomain['state']) {
  const saved = findSite(id)?.pendingDomains ?? [];
  const index = saved.findIndex((entry) => entry.domain === domain);
  setPendingDomains(
    id,
    index < 0
      ? [...saved, { domain, state }]
      : saved.map((entry, at) => (at === index ? { domain, state } : entry)),
  );
}

export function clearPendingDomain(id: string, domain: string) {
  const saved = findSite(id)?.pendingDomains ?? [];
  setPendingDomains(
    id,
    saved.filter((entry) => entry.domain !== domain),
  );
}

export function setSiteTitle(id: string, title: string): DeployedSite {
  const site = getSite(id);
  const next = title === site.name ? null : title;
  if (site.title !== next) {
    database().prepare('UPDATE deployed_sites SET title=? WHERE id=?').run(next, id);
    emit(deployContract, 'sites', undefined);
  }
  return getSite(id);
}

export function unpublishedState(id: string): Unpublished | null {
  const row = database().prepare('SELECT unpublished FROM deployed_sites WHERE id=?').get(id) as
    Pick<Row, 'unpublished'> | undefined;
  return unpublished(row?.unpublished ?? null);
}

export function setUnpublished(id: string, state: Unpublished | null): void {
  database()
    .prepare('UPDATE deployed_sites SET unpublished=? WHERE id=?')
    .run(state ? JSON.stringify(unpublishedSchema.parse(state)) : null, id);
  emit(deployContract, 'sites', undefined);
}

export function forgetSite(id: string): void {
  database().prepare('DELETE FROM deployed_sites WHERE id=?').run(id);
  emit(deployContract, 'sites', undefined);
}
