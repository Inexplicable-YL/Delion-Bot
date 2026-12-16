export interface SiteDeployInput {
  path: string;
  projectName: string;
  provider?: string;
  siteId?: string;
  spa?: boolean;
}

export interface SiteDeployContext {
  sessionId: string;
  projectId: string | null;
  roots: string[];
  signal: AbortSignal;
  progress(stage: string): void;
}

export interface SiteDeployOutcome {
  ok: boolean;
  [key: string]: unknown;
}

export interface SiteDeployPlan {
  fields: { label: string; value: string }[];
  findings: { path: string; rule: string }[];
  run(context: SiteDeployContext): Promise<SiteDeployOutcome>;
}

export interface SiteDeployer {
  prepare(
    input: SiteDeployInput,
    context: SiteDeployContext,
  ): Promise<{ plan: SiteDeployPlan } | { outcome: SiteDeployOutcome }>;
}

let deployer: SiteDeployer | null = null;

export function registerSiteDeployer(next: SiteDeployer): void {
  deployer = next;
}

export function siteDeployer(): SiteDeployer | null {
  return deployer;
}

export const SITE_DEPLOY_TOOL = 'site_deploy';

export const SITE_DEPLOY_DESCRIPTION = `Publish a static website directory to the user's own Cloudflare, Netlify, Vercel or EdgeOne account. The result is public on the internet.
Before calling: tell the user the site will be public, run the delion command site_list, and ask the user to choose between creating a new site and updating an existing one. Never choose for them. Pass siteId only when the user chose to update that registered site; omit it to create a new site.
path must be a directory inside the workspace whose root contains a regular index.html. Never pass an .html file; stage a single page into its own directory first (see the deploy-site skill). Symlinks are skipped; .git, node_modules, .DS_Store and .env* are ignored. User files are never modified.
provider defaults to the platform the user set as default in Settings. Credentials are configured only by the user in Settings; never ask the user for a token.
On failure the platform's message is returned verbatim with retryable true or false. Retry only when retryable is true.`;
