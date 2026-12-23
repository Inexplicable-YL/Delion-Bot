import { t as i18nT } from '../../../core/protocol/i18n';
import { ArrowUpRightIcon } from '@heroicons/react/24/outline';
import { siCloudflare, siNetlify, siVercel } from 'simple-icons';
import { useId, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../core/protocol/contract';
import { ErrorText } from '../../../ui/Alert';
import { Button } from '../../../ui/Button';
import {
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../ui/Dialog';
import { Field } from '../../../ui/Field';
import { Input } from '../../../ui/Input';
import { SectionHeader } from '../../../ui/SectionHeader';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { StatusPill } from '../../../ui/StatusPill';
import { showToast } from '../../../ui/Toast';
import { cn } from '../../../ui/cn';
import {
  certificatePolicy,
  edgeoneAreas,
  isEdgeOne,
  providerNames,
  siteProviders,
  type CredentialInput,
  type CredentialStatus,
  type EdgeOneProvider,
  type SiteProvider,
} from '../contract';
import { credentialsKey, deployClient, useCredentialStatus } from './client';
import { certificateKeyGuides, edgeoneAreaNotes, guides, type Guide } from './guides';
import { HelpDetails, HelpHint } from './DialogHelp';
import { PermissionGaps } from './PermissionGaps';

const accountIdPlace = 'deploy.the_account_id_is';
const areaLabels = {
  global: 'deploy.global_including_continents',
  overseas: 'deploy.the_world_does_not',
  mainland: 'deploy.mainland_china',
} as const;
const none = 'none';
const edgeOneIconPath =
  'M29.7626 17.6726C29.9186 16.8053 30 15.9122 30 15C30 14.2289 29.9418 13.4715 29.8296 12.7317C29.7863 12.4459 29.537 12.24 29.2479 12.24H19.6002C19.2846 12.24 19.0549 11.9406 19.1366 11.6358L20.2786 7.37365C20.3629 7.05888 20.6482 6.84 20.9741 6.84H26.7042C27.085 6.84 27.311 6.41967 27.0852 6.11308C24.3542 2.4055 19.958 0 15 0C6.71573 0 0 6.71573 0 15C0 18.7716 1.39201 22.2181 3.69031 24.8538C3.93505 25.1345 4.3845 25.0183 4.48045 24.6585L7.79929 12.2128C7.86024 11.9843 7.68798 11.76 7.45145 11.76H4.56879C4.25342 11.76 4.02374 11.4611 4.105 11.1564L5.04091 7.64671C5.11113 7.38341 5.35001 7.20146 5.62245 7.19582C8.76294 7.13081 11.8663 6.30873 14.6218 4.80439C14.9066 4.64891 15.2509 4.90924 15.1673 5.22275L9.06239 28.1162C8.97122 28.458 9.14128 28.8173 9.47015 28.9478C11.1813 29.6268 13.0471 30 15 30C19.7347 30 23.9571 27.8063 26.7061 24.3799C26.9497 24.0764 26.7261 23.64 26.3369 23.64H16.5456C16.23 23.64 16.0003 23.3406 16.0819 23.0358L17.224 18.7736C17.3083 18.4589 17.5936 18.24 17.9194 18.24H29.0704C29.4084 18.24 29.7028 18.0052 29.7626 17.6726Z';
const simpleIconViewBox = '-2 -2 28 28';
const edgeOneIcon = { path: edgeOneIconPath, viewBox: '-1.5 -1.5 33 33' };
const providerIcons: Record<SiteProvider, { path: string; viewBox: string }> = {
  cloudflare: { path: siCloudflare.path, viewBox: simpleIconViewBox },
  netlify: { path: siNetlify.path, viewBox: simpleIconViewBox },
  vercel: { path: siVercel.path, viewBox: simpleIconViewBox },
  edgeone: edgeOneIcon,
  'edgeone-china': edgeOneIcon,
};

function ProviderIcon({ provider }: { provider: SiteProvider }) {
  const icon = providerIcons[provider];
  return (
    <svg aria-hidden className="size-4" fill="currentColor" viewBox={icon.viewBox}>
      <path d={icon.path} />
    </svg>
  );
}

function useCredentialMutation<T>(run: (input: T) => Promise<CredentialStatus>) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (next) => cache.setQueryData(credentialsKey, next),
  });
}

export function CredentialsPanel() {
  const status = useCredentialStatus();
  const [editing, setEditing] = useState<SiteProvider | null>(null);
  const [removing, setRemoving] = useState<SiteProvider | null>(null);
  const [keying, setKeying] = useState<EdgeOneProvider | null>(null);
  const setDefault = useCredentialMutation((provider: SiteProvider | null) =>
    deployClient.setDefault(provider),
  );
  const remove = useCredentialMutation((provider: SiteProvider) =>
    deployClient.removeCredential(provider),
  );
  const data = status.data;
  const configured = data ? siteProviders.filter((provider) => data.configured[provider]) : [];
  return (
    <div className="grid gap-8">
      <SectionHeader title={i18nT('deploy.website_publishing')} />
      {status.error && <ErrorText>{errorMessage(status.error)}</ErrorText>}
      {data && (
        <>
          <SettingsGroup settingId="sites-default" title={i18nT('deploy.default_platform')}>
            <SettingRow
              description={i18nT('deploy.when_the_agent_is')}
              settingId="sites-default-provider"
              title={i18nT('deploy.publish_to_by_default')}
            >
              <Select
                disabled={!configured.length || setDefault.isPending}
                onValueChange={(next) =>
                  setDefault.mutate(next === none ? null : (next as SiteProvider))
                }
                value={data.defaultProvider ?? none}
              >
                <SelectTrigger
                  aria-label={i18nT('deploy.default_publishing_platform')}
                  className="w-40"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={none}>{i18nT('deploy.not_specified')}</SelectItem>
                  {configured.map((provider) => (
                    <SelectItem key={provider} value={provider}>
                      {i18nT(providerNames[provider])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {setDefault.error && <ErrorText>{errorMessage(setDefault.error)}</ErrorText>}
            </SettingRow>
          </SettingsGroup>
          <SettingsGroup settingId="sites-credentials" title={i18nT('deploy.platform_credentials')}>
            {siteProviders.map((provider) => {
              const configured = data.configured[provider];
              const status = configured ? i18nT('deploy.saved') : i18nT('deploy.not_configured');
              return (
                <SettingRow
                  description={i18nT(guides[provider].summary)}
                  key={provider}
                  leading={
                    <span
                      aria-hidden="true"
                      className="grid size-8 shrink-0 place-items-center rounded-chip bg-surface text-ink-2"
                    >
                      <ProviderIcon provider={provider} />
                    </span>
                  }
                  settingId={`sites-credential-${provider}`}
                  title={
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="flex items-center gap-2">
                        <span
                          aria-label={status}
                          className={cn(
                            'size-2 shrink-0 rounded-full',
                            configured ? 'bg-success' : 'bg-ink-3/50',
                          )}
                          role="img"
                          title={status}
                        />
                        <span className="whitespace-nowrap">{i18nT(providerNames[provider])}</span>
                      </span>
                      {isEdgeOne(provider) && data.certificateKey[provider] && (
                        <StatusPill className="whitespace-nowrap" size="sm" tone="green">
                          {i18nT('deploy.certificate_key_saved')}
                        </StatusPill>
                      )}
                    </span>
                  }
                >
                  <div className="flex gap-2">
                    <Button onClick={() => setEditing(provider)} size="sm" variant="secondary">
                      {data.configured[provider] ? i18nT('deploy.replace') : i18nT('deploy.add')}
                    </Button>
                    {isEdgeOne(provider) && data.configured[provider] && (
                      <Button onClick={() => setKeying(provider)} size="sm" variant="secondary">
                        {data.certificateKey[provider]
                          ? i18nT('deploy.certificate_key')
                          : i18nT('deploy.automatically_apply_for_a')}
                      </Button>
                    )}
                    {data.configured[provider] && (
                      <Button onClick={() => setRemoving(provider)} size="sm" variant="ghost">
                        {i18nT('deploy.remove')}
                      </Button>
                    )}
                  </div>
                </SettingRow>
              );
            })}
          </SettingsGroup>
        </>
      )}
      {editing && <CredentialDialog onClose={() => setEditing(null)} provider={editing} />}
      {keying && data && (
        <CertificateKeyDialog
          onClose={() => setKeying(null)}
          provider={keying}
          saved={data.certificateKey[keying]}
        />
      )}
      <ConfirmDialog
        busy={remove.isPending}
        confirmLabel={i18nT('deploy.remove')}
        description={
          removing
            ? i18nT('deploy.published_sites_are_not', {
                value0: i18nT(providerNames[removing]),
                value1:
                  isEdgeOne(removing) && data?.certificateKey[removing]
                    ? i18nT('deploy.and_tencent_cloud_api')
                    : '',
              })
            : ''
        }
        destructive
        error={remove.error ? errorMessage(remove.error) : null}
        onConfirm={() =>
          removing && remove.mutate(removing, { onSuccess: () => setRemoving(null) })
        }
        onOpenChange={(open) => !open && !remove.isPending && setRemoving(null)}
        open={removing !== null}
        title={i18nT('deploy.remove_credentials')}
      />
    </div>
  );
}

function CredentialDialog({ provider, onClose }: { provider: SiteProvider; onClose: () => void }) {
  const name = i18nT(providerNames[provider]);
  const tokenId = useId();
  const [token, setToken] = useState('');
  const [extra, setExtra] = useState('');
  const [area, setArea] = useState<(typeof edgeoneAreas)[number]>('global');
  const cache = useQueryClient();
  const save = useMutation({
    mutationFn: (input: CredentialInput) => deployClient.saveCredential(input),
    onSuccess: (result) => cache.setQueryData(credentialsKey, result.status),
  });
  const open = useMutation({ mutationFn: () => deployClient.openTokenPage(provider) });
  const lookup = useMutation({
    mutationFn: (apiToken: string) => deployClient.cloudflareAccounts(apiToken),
  });
  const findAccounts = (value: string) => {
    const apiToken = value.trim();
    if (provider !== 'cloudflare' || !apiToken) return;
    if (apiToken === lookup.variables && !lookup.isError) return;
    lookup.mutate(apiToken, {
      onSuccess: (accounts) =>
        setExtra((current) =>
          accounts.length === 1
            ? accounts[0]!.id
            : accounts.length && !accounts.some((account) => account.id === current.trim())
              ? ''
              : current,
        ),
    });
  };
  const current = lookup.variables === token.trim();
  const accounts = current ? lookup.data : undefined;
  const accountHint = !current
    ? undefined
    : lookup.isPending
      ? i18nT('deploy.reading_account_number')
      : lookup.error
        ? i18nT('deploy.please_fill_in_the_3', {
            value0: errorMessage(lookup.error),
          })
        : accounts?.length === 1
          ? accounts[0]!.name
          : accounts?.length === 0
            ? i18nT('deploy.no_account_found_please')
            : undefined;
  const input = (): CredentialInput => {
    if (provider === 'cloudflare') return { provider, apiToken: token, accountId: extra };
    if (provider === 'vercel') return { provider, token, teamId: extra || undefined };
    if (provider === 'edgeone' || provider === 'edgeone-china') return { provider, token, area };
    return { provider, token };
  };
  const ready = token.trim() && (provider !== 'cloudflare' || extra.trim());
  const reset = () => (save.isError || save.isSuccess) && save.reset();
  return (
    <Dialog onOpenChange={(open) => !open && !save.isPending && onClose()} open>
      <DialogContent className="flex flex-col overflow-hidden" size="lg">
        <DialogHeader>
          <DialogTitle>{i18nT('deploy.configure_publishing_credentials')}</DialogTitle>
          <DialogClose
            aria-label={i18nT('deploy.close_configuration', { value0: name })}
            disabled={save.isPending}
          />
        </DialogHeader>
        <DialogDescription className="sr-only">{i18nT(guides[provider].summary)}</DialogDescription>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending && ready)
              save.mutate(input(), {
                onSuccess: (result) => {
                  if (!result.gaps.length) onClose();
                },
              });
          }}
        >
          <div className="-mx-6 grid min-h-0 gap-4 overflow-y-auto px-6 pt-4 pb-1">
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                <label className="text-ui-body" htmlFor={tokenId}>
                  API Token <HelpHint text={i18nT(guides[provider].summary)} />
                </label>
                <Button
                  className="-mr-2 text-ui-button-sm"
                  onClick={() => open.mutate()}
                  size="sm"
                  type="button"
                  variant="link"
                >
                  {i18nT('deploy.go_to')}
                  {name}
                  {i18nT('deploy.create_token')}
                  <ArrowUpRightIcon />
                </Button>
              </div>
              <Input
                aria-label={`${name} API Token`}
                autoComplete="off"
                autoFocus
                disabled={save.isPending}
                id={tokenId}
                type="password"
                value={token}
                onBlur={() => findAccounts(token)}
                onChange={(event) => {
                  setToken(event.target.value);
                  reset();
                  if ((event.nativeEvent as InputEvent).inputType === 'insertFromPaste')
                    findAccounts(event.target.value);
                }}
              />
              {open.error && <ErrorText>{errorMessage(open.error)}</ErrorText>}
            </div>
            {provider === 'cloudflare' && (
              <Field
                hint={accountHint}
                label={
                  <span>
                    Account ID <HelpHint text={i18nT(accountIdPlace)} />
                  </span>
                }
              >
                {accounts && accounts.length > 1 ? (
                  <Select
                    disabled={save.isPending}
                    onValueChange={(next) => {
                      setExtra(next);
                      reset();
                    }}
                    value={extra}
                  >
                    <SelectTrigger
                      aria-label={i18nT('deploy.cloudflare_account')}
                      className="w-full"
                    >
                      <SelectValue placeholder={i18nT('deploy.select_account')} />
                    </SelectTrigger>
                    <SelectContent>
                      {accounts.map((account) => (
                        <SelectItem key={account.id} value={account.id}>
                          {account.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    aria-label="Cloudflare Account ID"
                    autoComplete="off"
                    disabled={save.isPending}
                    value={extra}
                    onChange={(event) => {
                      setExtra(event.target.value);
                      reset();
                    }}
                  />
                )}
              </Field>
            )}
            {provider === 'vercel' && (
              <Field
                label={
                  <span>
                    {i18nT('deploy.team_id_optional')}

                    <HelpHint text={i18nT('deploy.when_publishing_to_a')} />
                  </span>
                }
              >
                <Input
                  aria-label="Vercel Team ID"
                  autoComplete="off"
                  disabled={save.isPending}
                  value={extra}
                  onChange={(event) => {
                    setExtra(event.target.value);
                    reset();
                  }}
                />
              </Field>
            )}
            {isEdgeOne(provider) && (
              <Field
                hint={i18nT(edgeoneAreaNotes[area])}
                label={
                  <span>
                    {i18nT('deploy.acceleration_area_2')}
                    <HelpHint text={i18nT('deploy.only_for_new_projects')} />
                  </span>
                }
              >
                <Select
                  disabled={save.isPending}
                  onValueChange={(next) => {
                    setArea(next as typeof area);
                    reset();
                  }}
                  value={area}
                >
                  <SelectTrigger
                    aria-label={i18nT('deploy.acceleration_area', { value0: name })}
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {edgeoneAreas.map((option) => (
                      <SelectItem key={option} value={option}>
                        {i18nT(areaLabels[option])}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
            {save.data && <PermissionGaps result={save.data} />}
            {save.error && <ErrorText>{errorMessage(save.error)}</ErrorText>}
            <GuideDetails guide={guides[provider]} />
          </div>
          <DialogFooter className="shrink-0">
            <Button disabled={save.isPending} onClick={onClose} type="button" variant="secondary">
              {save.data ? i18nT('deploy.complete') : i18nT('deploy.cancel')}
            </Button>
            <Button disabled={save.isPending || !ready} type="submit" variant="accent">
              {save.isPending ? i18nT('deploy.verifying') : i18nT('deploy.verify_and_save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GuideDetails({ guide }: { guide: Guide }) {
  return (
    <HelpDetails title={i18nT('deploy.configuration_tutorial_and_permissions')}>
      <div className="mt-3 grid min-w-0 gap-4 text-ui-callout wrap-anywhere">
        <section className="grid gap-2">
          <h3 className="text-ui-headline text-ink">{i18nT('deploy.required_permissions')}</h3>
          <ul className="grid gap-2">
            {guide.permissions.map((permission) => (
              <li className="grid gap-0.5" key={permission.name}>
                <span className="flex flex-wrap items-center gap-2 text-ink">
                  {i18nT(permission.name)}
                  <StatusPill
                    size="sm"
                    tone={permission.need === i18nT('deploy.required') ? 'accent' : 'neutral'}
                  >
                    {i18nT(permission.need)}
                  </StatusPill>
                </span>
                <span className="text-ink-2">{i18nT(permission.why)}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="grid gap-2">
          <h3 className="text-ui-headline text-ink">{i18nT('deploy.configuration_steps')}</h3>
          <ol className="grid list-decimal gap-1.5 pl-5 text-ink-2 marker:text-ink-2">
            {guide.steps.map((step) => (
              <li key={step}>{i18nT(step)}</li>
            ))}
          </ol>
        </section>
        {guide.access && (
          <section className="grid gap-2">
            <h3 className="text-ui-headline text-ink">{i18nT('deploy.who_can_open_the')}</h3>
            <p className="text-ink-2">{i18nT(guide.access)}</p>
          </section>
        )}
        {guide.caveat && (
          <section className="grid gap-2">
            <h3 className="text-ui-headline text-ink">{i18nT('deploy.note')}</h3>
            <p className="text-ink-2">{i18nT(guide.caveat)}</p>
          </section>
        )}
      </div>
    </HelpDetails>
  );
}

function CertificateKeyDialog({
  provider,
  saved,
  onClose,
}: {
  provider: EdgeOneProvider;
  saved: boolean;
  onClose: () => void;
}) {
  const name = i18nT(providerNames[provider]);
  const guide = certificateKeyGuides[provider];
  const [secretId, setSecretId] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [copied, setCopied] = useState<'done' | 'failed' | null>(null);
  const [replacing, setReplacing] = useState(false);
  const cache = useQueryClient();
  const save = useMutation({
    mutationFn: () => deployClient.saveCertificateKey({ provider, secretId, secretKey }),
    onSuccess: (result) => {
      cache.setQueryData(credentialsKey, result.status);
      showToast({
        variant: 'success',
        title: i18nT('deploy.tencent_cloud_api_key'),
      });
    },
  });
  const remove = useMutation({
    mutationFn: () => deployClient.removeCertificateKey(provider),
    onSuccess: (next) => {
      cache.setQueryData(credentialsKey, next);
      showToast({
        variant: 'success',
        title: i18nT('deploy.tencent_cloud_api_key_2'),
      });
      onClose();
    },
  });
  const open = useMutation({ mutationFn: () => deployClient.openCertificateKeyPage(provider) });
  const busy = save.isPending || remove.isPending;
  const ready = secretId.trim() && secretKey.trim();
  const typed = Boolean(secretId || secretKey);
  const editing = !saved || replacing || Boolean(save.data);
  const keepOpen = (event: Event) => {
    if (busy || typed) event.preventDefault();
  };
  const reset = () => (save.isError || save.isSuccess) && save.reset();
  const copy = () =>
    navigator.clipboard.writeText(certificatePolicy).then(
      () => setCopied('done'),
      () => setCopied('failed'),
    );
  return (
    <Dialog onOpenChange={(next) => !next && !busy && onClose()} open>
      <DialogContent
        className="flex flex-col overflow-hidden"
        onEscapeKeyDown={keepOpen}
        onInteractOutside={keepOpen}
        size="lg"
      >
        <DialogHeader>
          <DialogTitle>{i18nT('deploy.automatically_apply_for_a')}</DialogTitle>
          <DialogClose
            aria-label={i18nT('deploy.close_certificate_key', { value0: name })}
            disabled={busy}
          />
        </DialogHeader>
        <DialogDescription>
          {name} · {editing ? i18nT(guide.summary) : i18nT('deploy.tencent_cloud_api_key')}
        </DialogDescription>
        {!editing && remove.error && <ErrorText>{errorMessage(remove.error)}</ErrorText>}
        {!editing && (
          <DialogFooter>
            <Button disabled={busy} onClick={() => remove.mutate()} type="button" variant="ghost">
              {remove.isPending ? i18nT('deploy.removing') : i18nT('deploy.remove_key')}
            </Button>
            <Button disabled={busy} onClick={onClose} type="button" variant="secondary">
              {i18nT('deploy.close')}
            </Button>
            <Button
              disabled={busy}
              onClick={() => setReplacing(true)}
              type="button"
              variant="accent"
            >
              {i18nT('deploy.change_key')}
            </Button>
          </DialogFooter>
        )}
        {editing && (
          <form
            className="flex min-h-0 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && ready)
                save.mutate(undefined, {
                  onSuccess: (result) => {
                    if (!result.gaps.length) onClose();
                  },
                });
            }}
          >
            <div className="-mx-6 grid min-h-0 gap-4 overflow-y-auto px-6 pt-4 pb-1">
              <Field label="SecretId">
                <Input
                  aria-label={`${name} SecretId`}
                  autoComplete="off"
                  autoFocus
                  disabled={busy}
                  type="password"
                  value={secretId}
                  onChange={(event) => {
                    setSecretId(event.target.value);
                    reset();
                  }}
                />
              </Field>
              <Field label="SecretKey">
                <Input
                  aria-label={`${name} SecretKey`}
                  autoComplete="off"
                  disabled={busy}
                  type="password"
                  value={secretKey}
                  onChange={(event) => {
                    setSecretKey(event.target.value);
                    reset();
                  }}
                />
              </Field>
              {save.data && <PermissionGaps result={save.data} />}
              {save.error && (
                <ErrorText>
                  {i18nT('deploy.not_saved')}
                  {errorMessage(save.error)}
                </ErrorText>
              )}
              {open.error && <ErrorText>{errorMessage(open.error)}</ErrorText>}
              {copied === 'failed' && (
                <ErrorText>
                  {i18nT('deploy.copy_failed_please_copy')} {certificatePolicy.replace(/\s+/g, ' ')}
                </ErrorText>
              )}
              <GuideDetails guide={guide} />
            </div>
            <DialogFooter className="shrink-0">
              <div className="mr-auto flex flex-wrap gap-2">
                <Button onClick={() => open.mutate()} type="button" variant="link">
                  {i18nT('deploy.tencent_cloud_access_management')}

                  <ArrowUpRightIcon />
                </Button>
                <Button onClick={() => void copy()} type="button" variant="link">
                  {copied === 'done'
                    ? i18nT('deploy.copied')
                    : i18nT('deploy.copy_permission_policy')}
                </Button>
              </div>
              <Button
                disabled={busy}
                onClick={() => (replacing && !save.data ? setReplacing(false) : onClose())}
                type="button"
                variant="secondary"
              >
                {save.data ? i18nT('deploy.complete') : i18nT('deploy.cancel')}
              </Button>
              <Button disabled={busy || !ready} type="submit" variant="accent">
                {save.isPending ? i18nT('deploy.verifying') : i18nT('deploy.verify_and_save')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
