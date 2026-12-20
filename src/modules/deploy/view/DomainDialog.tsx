import { t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { errorMessage } from '../../../core/protocol/contract';
import { Callout, ErrorText } from '../../../ui/Alert';
import { Button } from '../../../ui/Button';
import {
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { StatusPill } from '../../../ui/StatusPill';
import { showToast } from '../../../ui/Toast';
import {
  composeDomain,
  domainName,
  domainStateLabels,
  isEdgeOne,
  providerNames,
  siteTitle,
  subdomainName,
  takesOtherApex,
  type DeployedSite,
  type DomainBinding,
  type DomainTarget,
} from '../contract';
import { deployClient } from './client';
import { HelpDetails, HelpHint } from './DialogHelp';

const statePill: Record<
  DomainBinding['state'],
  { label: string; tone: 'green' | 'orange' | 'red' }
> = {
  active: { label: domainStateLabels.active, tone: 'green' },
  certificate: { label: domainStateLabels.certificate, tone: 'orange' },
  pending: { label: domainStateLabels.pending, tone: 'orange' },
  failed: { label: domainStateLabels.failed, tone: 'red' },
};

function Bound({ binding }: { binding: DomainBinding }) {
  return (
    <li className="grid min-w-0 gap-1">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-ui-body text-ink" title={binding.domain}>
          {binding.domain}
        </span>
        <StatusPill
          className="shrink-0 whitespace-nowrap"
          size="sm"
          tone={statePill[binding.state].tone}
        >
          {i18nT(statePill[binding.state].label)}
        </StatusPill>
        {binding.state === 'active' && <HelpHint text={binding.note} />}
      </div>
      {binding.state === 'failed' && <ErrorText>{binding.note}</ErrorText>}
      {binding.state === 'certificate' && (
        <HelpDetails title={i18nT('deploy.certificate_application_details')}>
          <p className="text-ui-subhead wrap-anywhere text-ink-2">{binding.note}</p>
        </HelpDetails>
      )}
      {(binding.state === 'pending' || binding.records.length > 0) && (
        <Callout tone="info">
          {binding.state === 'pending' && <p>{binding.note}</p>}
          {binding.records.length > 0 && (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-1 font-mono select-text not-first:mt-2">
              {binding.records.map((record) => (
                <div className="contents" key={`${record.type}:${record.name}:${record.value}`}>
                  <dt className="text-ink-2">{record.type}</dt>
                  <dd className="min-w-0 break-all text-ink">{record.name}</dd>
                  <dd className="min-w-0 break-all text-ink">{record.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </Callout>
      )}
    </li>
  );
}

const otherApex = 'other';

export function DomainDialog({ site, onClose }: { site: DeployedSite; onClose: () => void }) {
  const [picked, setPicked] = useState('');
  const [typedApex, setTypedApex] = useState('');
  const [subdomain, setSubdomain] = useState('');
  const options = useQuery({
    queryKey: ['deploy', 'domains', site.id],
    queryFn: () => deployClient.domainOptions(site.id),
    gcTime: 0,
    retry: false,
  });
  const inspect = useMutation({
    mutationFn: (target: DomainTarget) => deployClient.checkDomain({ id: site.id, ...target }),
  });
  const bind = useMutation({
    mutationFn: (target: DomainTarget) => deployClient.bindDomain({ id: site.id, ...target }),
    onSuccess: async (binding) => {
      setSubdomain('');
      inspect.reset();
      showToast({
        variant: binding.state === 'failed' ? 'error' : 'success',
        title: `${binding.domain}：${i18nT(statePill[binding.state].label)}`,
        description: binding.state === 'failed' ? binding.note : undefined,
      });
      await options.refetch();
    },
  });
  const data = options.data;
  const usable = data?.choices.filter((choice) => choice.binding !== 'unsupported') ?? [];
  const allowOther = takesOtherApex(site.provider);
  const typing = !usable.length || (allowOther && picked === otherApex);
  const apex = typing
    ? typedApex
    : usable.some((choice) => choice.domain === picked)
      ? picked
      : (usable[0]?.domain ?? '');
  const parsedApex = domainName.safeParse(apex);
  const apexValid = parsedApex.success;
  const sub = subdomainName.safeParse(subdomain);
  const target = apexValid && sub.success ? { apex: parsedApex.data, subdomain: sub.data } : null;
  const busy = inspect.isPending || bind.isPending;
  const domain = target && composeDomain(target);
  const conflicts = inspect.data?.domain === domain ? inspect.data.conflicts : [];
  const blocking = conflicts.some((conflict) => conflict.blocking);
  const needsConfirmation = !blocking && conflicts.some((conflict) => conflict.ask);
  const reset = () => {
    inspect.reset();
    bind.reset();
  };
  return (
    <Dialog onOpenChange={(open) => !open && !busy && onClose()} open>
      <DialogContent className="flex flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{i18nT('deploy.custom_domain_name')}</DialogTitle>
          <DialogClose aria-label={i18nT('deploy.close')} disabled={busy} />
        </DialogHeader>
        <DialogDescription className="sr-only">
          {i18nT(providerNames[site.provider])} · {siteTitle(site)}
        </DialogDescription>
        <div className="-mx-6 min-h-0 overflow-y-auto px-6">
          {options.error && <ErrorText className="mt-3">{errorMessage(options.error)}</ErrorText>}
          {!data && !options.error && (
            <p className="mt-3 text-ui-callout text-ink-2">
              {i18nT('deploy.querying_domain_name')}
            </p>
          )}
          {data && (
            <div className="mt-3 grid gap-4 wrap-anywhere">
              {(usable.length > 1 || (usable.length > 0 && allowOther)) && (
                <Field label={i18nT('deploy.primary_domain_name')}>
                  <Select
                    disabled={busy}
                    onValueChange={(next) => {
                      setPicked(next);
                      reset();
                    }}
                    value={typing ? otherApex : apex}
                  >
                    <SelectTrigger
                      aria-label={i18nT('deploy.primary_domain_name')}
                      className="w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {usable.map((choice) => (
                        <SelectItem key={choice.domain} value={choice.domain}>
                          {choice.domain}
                        </SelectItem>
                      ))}
                      {allowOther && (
                        <SelectItem value={otherApex}>
                          {i18nT('deploy.other_primary_domain_names')}
                        </SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {typing && (
                <Field
                  error={
                    typedApex && !apexValid ? i18nT('deploy.the_primary_domain_name') : undefined
                  }
                  label={
                    usable.length
                      ? i18nT('deploy.other_primary_domain_names')
                      : i18nT('deploy.primary_domain_name')
                  }
                >
                  <Input
                    aria-label={
                      usable.length
                        ? i18nT('deploy.other_primary_domain_names')
                        : i18nT('deploy.primary_domain_name')
                    }
                    autoComplete="off"
                    disabled={busy}
                    placeholder="example.com"
                    value={typedApex}
                    onChange={(event) => {
                      setTypedApex(event.target.value);
                      reset();
                    }}
                  />
                </Field>
              )}
              <Field
                error={
                  subdomain && !sub.success ? i18nT(sub.error.issues[0]?.message ?? '') : undefined
                }
                label={
                  <span>
                    {i18nT('deploy.subdomain')}
                    <HelpHint text={i18nT('deploy.fill_in_to_bind')} />
                  </span>
                }
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <Input
                    aria-label={i18nT('deploy.subdomain')}
                    className="min-w-0 flex-1"
                    autoComplete="off"
                    disabled={busy || !apexValid}
                    placeholder={i18nT('deploy.www_or')}
                    value={subdomain}
                    onChange={(event) => {
                      setSubdomain(event.target.value);
                      reset();
                    }}
                  />
                  {apexValid && (!sub.success || sub.data !== domain) && (
                    <span
                      className="max-w-1/2 truncate text-ui-body text-ink-2"
                      title={domain || parsedApex.data}
                    >
                      {domain === parsedApex.data ? '' : '.'}
                      {parsedApex.data}
                    </span>
                  )}
                </div>
              </Field>
              {conflicts
                .filter((conflict) => (blocking ? conflict.blocking : conflict.ask))
                .map((conflict) => (
                  <p
                    className={
                      blocking ? 'text-ui-subhead text-danger' : 'text-ui-subhead text-warning'
                    }
                    key={conflict.message}
                  >
                    {conflict.message}
                  </p>
                ))}
              {inspect.error && <ErrorText>{errorMessage(inspect.error)}</ErrorText>}
              {bind.error && <ErrorText>{errorMessage(bind.error)}</ErrorText>}
              {data.lookupErrors.map((error) => (
                <p className="text-ui-subhead text-warning" key={error.provider}>
                  {i18nT(providerNames[error.provider])}：{error.message}
                </p>
              ))}
              {isEdgeOne(site.provider) && !needsConfirmation && (
                <p className="text-ui-subhead text-ink-2">
                  {i18nT('deploy.when_the_acceleration_area_2')}
                </p>
              )}
            </div>
          )}
          {data && data.bound.length > 0 && (
            <section className="mt-4 grid gap-2">
              <h4 className="text-ui-callout text-ink-2">{i18nT('deploy.bound')}</h4>
              <ul className="grid gap-3">
                {data.bound.map((binding) => (
                  <Bound binding={binding} key={binding.domain} />
                ))}
              </ul>
            </section>
          )}
        </div>
        <DialogFooter className="shrink-0">
          <Button
            disabled={options.isFetching || busy}
            onClick={() => {
              reset();
              void options.refetch();
            }}
            variant="secondary"
          >
            {options.isFetching && data ? i18nT('deploy.checking') : i18nT('deploy.recheck')}
          </Button>
          <Button
            disabled={!data || !target || busy}
            onClick={() => {
              if (!target) return;
              if (needsConfirmation) {
                bind.mutate(target);
                return;
              }
              inspect.mutate(target, {
                onSuccess: (check) => {
                  if (!check.conflicts.some((conflict) => conflict.blocking || conflict.ask))
                    bind.mutate(target);
                },
              });
            }}
            variant="accent"
          >
            {inspect.isPending
              ? i18nT('deploy.checking')
              : bind.isPending
                ? i18nT('deploy.binding')
                : needsConfirmation
                  ? i18nT('deploy.still_bound')
                  : i18nT('deploy.binding_2')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
