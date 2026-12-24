import { t as i18nT } from '../../../core/protocol/i18n';
import { z } from 'zod';
import { emit, hostPorts } from '../../../core/ports';
import { toolError } from '../../../core/capabilities/domain-tools';
import {
  certificateKeyInput,
  credentialInput,
  deployContract,
  edgeoneProviders,
  providerNames,
  siteProvider,
  siteProviders,
  type CertificateKeyInput,
  type CredentialInput,
  type CredentialStatus,
  type EdgeOneProvider,
  type PermissionGap,
  type SavedCredential,
  type SiteProvider,
} from '../contract';

export const CREDENTIALS_NAMESPACE = 'site-deploy';
export const DEFAULT_NAMESPACE = 'site-deploy-default';

export type Credential<P extends SiteProvider = SiteProvider> = Omit<
  Extract<CredentialInput, { provider: P }>,
  'provider'
>;

const stored = z.object({
  cloudflare: credentialInput.options[0].omit({ provider: true }).optional(),
  netlify: credentialInput.options[1].omit({ provider: true }).optional(),
  vercel: credentialInput.options[2].omit({ provider: true }).optional(),
  edgeone: credentialInput.options[3].omit({ provider: true }).optional(),
  'edgeone-china': credentialInput.options[4].omit({ provider: true }).optional(),
});

type Stored = z.infer<typeof stored>;

function read(): Stored {
  const raw = hostPorts().secrets.read(CREDENTIALS_NAMESPACE);
  return raw ? stored.parse(JSON.parse(raw)) : {};
}

function write(next: Stored): Promise<void> {
  const secrets = hostPorts().secrets;
  if (Object.values(next).some(Boolean))
    return secrets.write(CREDENTIALS_NAMESPACE, JSON.stringify(next));
  return secrets.remove(CREDENTIALS_NAMESPACE);
}

export function defaultProvider(): SiteProvider | null {
  const value = siteProvider.safeParse(hostPorts().secrets.read(DEFAULT_NAMESPACE)).data ?? null;
  return value && read()[value] ? value : null;
}

export function credentialStatus(): CredentialStatus {
  const current = read();
  return {
    configured: Object.fromEntries(
      siteProviders.map((name) => [name, Boolean(current[name])]),
    ) as Record<SiteProvider, boolean>,
    defaultProvider: defaultProvider(),
    certificateKey: Object.fromEntries(
      edgeoneProviders.map((name) => [name, Boolean(current[name]?.certificateKey)]),
    ) as Record<EdgeOneProvider, boolean>,
  };
}

const changed = () => emit(deployContract, 'credentials', undefined);

export async function saveCredential(
  input: CredentialInput,
  verify: (provider: SiteProvider, credential: Credential) => Promise<void>,
  checkPermissions: (
    provider: SiteProvider,
    credential: Credential,
  ) => Promise<PermissionGap[]> = async () => [],
): Promise<SavedCredential> {
  const { provider, ...credential } = credentialInput.parse(input);
  const clean = Object.fromEntries(
    Object.entries(credential).filter(([, value]) => value !== '' && value !== undefined),
  ) as Credential;
  const gaps = await checkPermissions(provider, clean);
  await verify(provider, clean).catch((error: unknown) => {
    if (!gaps.some((gap) => gap.required)) throw error;
  });
  const previous = read()[provider];
  const kept =
    previous &&
    'certificateKey' in previous &&
    previous.certificateKey &&
    !('certificateKey' in clean)
      ? { certificateKey: previous.certificateKey }
      : {};
  await write({ ...read(), [provider]: { ...clean, ...kept } });
  if (!defaultProvider()) await hostPorts().secrets.write(DEFAULT_NAMESPACE, provider);
  changed();
  return { gaps, status: credentialStatus() };
}

export async function saveCertificateKey(
  input: CertificateKeyInput,
  check: (
    provider: EdgeOneProvider,
    credential: Credential<EdgeOneProvider>,
  ) => Promise<PermissionGap[]>,
): Promise<SavedCredential> {
  const { provider, ...key } = certificateKeyInput.parse(input);
  const saved = read()[provider];
  if (!saved)
    throw new Error(i18nT('deploy.please_add_the_api', { value0: i18nT(providerNames[provider]) }));
  const next = { ...saved, certificateKey: key };
  const gaps = await check(provider, next);
  await write({ ...read(), [provider]: next });
  const kept = read()[provider]?.certificateKey;
  if (kept?.secretId !== key.secretId || kept.secretKey !== key.secretKey)
    throw new Error(i18nT('deploy.failed_to_write_the'));
  changed();
  return { gaps, status: credentialStatus() };
}

export async function removeCertificateKey(provider: EdgeOneProvider): Promise<CredentialStatus> {
  const saved = read()[provider];
  if (saved?.certificateKey) {
    const { certificateKey: _, ...rest } = saved;
    await write({ ...read(), [provider]: rest });
    changed();
  }
  return credentialStatus();
}

export async function removeCredential(provider: SiteProvider): Promise<CredentialStatus> {
  const { [provider]: _, ...rest } = read();
  await write(rest);
  if (hostPorts().secrets.read(DEFAULT_NAMESPACE) === provider)
    await hostPorts().secrets.remove(DEFAULT_NAMESPACE);
  changed();
  return credentialStatus();
}

export async function setDefaultProvider(provider: SiteProvider | null): Promise<CredentialStatus> {
  if (provider && !read()[provider])
    throw new Error(
      i18nT('deploy.please_add_the_credentials', { value0: i18nT(providerNames[provider]) }),
    );
  if (provider) await hostPorts().secrets.write(DEFAULT_NAMESPACE, provider);
  else await hostPorts().secrets.remove(DEFAULT_NAMESPACE);
  changed();
  return credentialStatus();
}

const setupHint = 'deploy.please_tell_users_to';

export function credentialFor<P extends SiteProvider>(provider: P): Credential<P>;
export function credentialFor(provider: SiteProvider): Credential {
  const value = read()[provider];
  if (!value)
    throw toolError(
      'NOT_CONFIGURED',
      i18nT('deploy.credentials_for_have_not', {
        value0: i18nT(providerNames[provider]),
        value1: i18nT(setupHint),
      }),
    );
  return value;
}

export function resolveProvider(requested?: string): SiteProvider {
  if (requested !== undefined) {
    const parsed = siteProvider.safeParse(requested);
    if (!parsed.success)
      throw toolError(
        'INVALID_INPUT',
        i18nT('deploy.provider_can_only_be', {
          value0: siteProviders.join('、'),
        }),
      );
    credentialFor(parsed.data);
    return parsed.data;
  }
  const preferred = defaultProvider();
  if (preferred) return preferred;
  const configured = siteProviders.filter((name) => read()[name]);
  if (configured.length === 1) return configured[0]!;
  if (configured.length === 0)
    throw toolError(
      'NOT_CONFIGURED',
      i18nT('deploy.no_website_publishing_platform', { value0: i18nT(setupHint) }),
    );
  throw toolError(
    'INVALID_INPUT',
    i18nT('deploy.is_configured_but_has', {
      value0: configured.map((name) => i18nT(providerNames[name])).join('、'),
    }),
  );
}
