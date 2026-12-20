import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AdjustmentsHorizontalIcon as SlidersHorizontal,
  LockClosedIcon as Lock,
} from '@heroicons/react/24/outline';
import type { AgentCapabilityView } from '../../../../core/protocol/capabilities';
import { Button } from '../../../../ui/Button';
import { Input } from '../../../../ui/Input';
import { Switch } from '../../../../ui/Switch';
import { SectionHeader } from '../../../../ui/SectionHeader';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { showToast } from '../../../../ui/Toast';
import { SearchConfigDialog } from './SearchConfigDialog';
import { ErrorText } from '../../../../ui/Alert';
import { Spinner } from '../../../../ui/Spinner';
import { capabilitiesClient, onWebSearchChanged } from '../client';
import { errorMessage } from '../../../../core/protocol/contract';

function groupByDomain(capabilities: AgentCapabilityView[]) {
  const groups = new Map<string, { id: string; label: string; items: AgentCapabilityView[] }>();
  for (const capability of capabilities) {
    const group = groups.get(capability.domain);
    if (group) group.items.push(capability);
    else
      groups.set(capability.domain, {
        id: capability.domain,
        label: capability.domainLabel,
        items: [capability],
      });
  }
  return [...groups.values()];
}

function SubagentLimit() {
  const queryClient = useQueryClient();
  const saved = useQuery({
    queryKey: ['capabilities', 'subagentLimit'],
    queryFn: () => capabilitiesClient.subagentLimit(),
  }).data;
  const [edited, setEdited] = useState<string | null>(null);
  if (saved === undefined) return null;
  const draft = edited ?? String(saved);
  const save = async () => {
    const limit = Number(draft);
    if (limit === saved) return;
    try {
      queryClient.setQueryData(
        ['capabilities', 'subagentLimit'],
        await capabilitiesClient.setSubagentLimit(limit),
      );
    } catch {
      showToast({
        variant: 'error',
        title: i18nT('settings.save_failed'),
        description: i18nT('settings.the_upper_limit_must'),
      });
    }
    setEdited(null);
  };
  return (
    <div
      className="flex items-center justify-between gap-4 border-b py-3 last:border-0"
      data-setting-id="capability-subagent-limit"
    >
      <div className="grid min-w-0 gap-0.5">
        <span className="truncate text-ui-body">
          {i18nT('settings.simultaneous_running_limit')}
        </span>
        <span className="line-clamp-2 text-ui-subhead text-ink-2">
          {i18nT('settings.the_number_of_sub')}
        </span>
      </div>
      <Input
        aria-label={i18nT('settings.maximum_number_of_sub')}
        className="w-20 shrink-0 text-center tabular-nums"
        max="16"
        min="1"
        step="1"
        type="number"
        value={draft}
        onBlur={() => void save()}
        onChange={(event) => setEdited(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
    </div>
  );
}

export function CapabilitiesSection() {
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ['capabilities', 'builtin'],
    queryFn: () => capabilitiesClient.listBuiltinCapabilities(),
    enabled: Boolean(window.nisyro),
  });
  const capabilities = list.data;
  const [busy, setBusy] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const watchCapabilities = (element: HTMLDivElement | null) => {
    if (!element) return;
    return onWebSearchChanged(
      () => void queryClient.invalidateQueries({ queryKey: ['capabilities', 'builtin'] }),
    );
  };

  const run = async (operation: () => Promise<AgentCapabilityView[]>) => {
    if (!window.nisyro || busy) return;
    setBusy(true);
    try {
      queryClient.setQueryData(['capabilities', 'builtin'], await operation());
    } catch (cause) {
      showToast({
        variant: 'error',
        title: i18nT('settings.save_failed'),
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  return (
    <div className="grid gap-10" data-setting-id="capabilities" ref={watchCapabilities}>
      <SectionHeader title={i18nT('settings.built_in_capabilities')} />
      {!window.nisyro ? (
        <p className="text-ui-body text-ink-2">
          {i18nT('settings.built_in_capability_configuration')}
        </p>
      ) : (
        <>
          {capabilities === undefined && !list.error ? (
            <SettingsGroup>
              <p
                className="flex items-center gap-2 py-3.5 text-ui-subhead text-ink-2"
                role="status"
              >
                <Spinner />
                {i18nT('settings.reading_capability_list')}
              </p>
            </SettingsGroup>
          ) : null}
          {capabilities && (
            <div className="grid gap-10">
              {groupByDomain(capabilities).map((group) => {
                const ptc = group.items.find((item) => item.name === 'run_code');
                const rows = ptc ? group.items.filter((item) => item !== ptc) : group.items;
                const toggleable = group.items.filter(
                  (item) => !item.lockedReason && item.name !== 'save_run_code_script',
                );
                const enabledCount = toggleable.filter((item) => item.enabled).length;
                const allEnabled = enabledCount === toggleable.length && toggleable.length > 0;
                const lockedReason = group.items.find((item) => item.lockedReason)?.lockedReason;
                return (
                  <SettingsGroup
                    action={
                      <div className="flex items-center gap-1">
                        {group.id === 'web' && (
                          <Button
                            aria-label={i18nT('settings.configure_search_service')}
                            title={i18nT('settings.configure_search_service')}
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => setSearchOpen(true)}
                          >
                            <SlidersHorizontal className="size-4" />
                          </Button>
                        )}
                        {(ptc || toggleable.length > 1) && (
                          <Switch
                            checked={allEnabled}
                            disabled={busy}
                            indeterminate={!allEnabled && enabledCount > 0}
                            label={
                              ptc
                                ? i18nT(group.label)
                                : `${i18nT(group.label)}：${allEnabled ? i18nT('settings.close_all') : i18nT('settings.turn_all_on')}`
                            }
                            onChange={(next) =>
                              void run(() =>
                                capabilitiesClient.setBuiltinDomain({
                                  domain: group.id,
                                  enabled: next,
                                }),
                              )
                            }
                          />
                        )}
                      </div>
                    }
                    description={
                      lockedReason ? (
                        <span className="flex items-center gap-1.5">
                          <Lock aria-hidden="true" className="size-4 shrink-0" />
                          {i18nT('settings.resident_ability')}
                          {lockedReason}
                        </span>
                      ) : ptc?.description ? (
                        i18nT(ptc.description)
                      ) : undefined
                    }
                    key={group.id}
                    settingId={`capabilities-${group.id}`}
                    title={i18nT(group.label)}
                  >
                    {rows.map((capability) => (
                      <div
                        className="flex items-start justify-between gap-4 border-b py-3 last:border-0"
                        data-setting-id={`capability-${capability.name}`}
                        key={capability.name}
                      >
                        <div className="grid min-w-0 gap-0.5">
                          <div className="flex min-w-0 items-baseline gap-2">
                            <span className="truncate text-ui-body">{i18nT(capability.label)}</span>
                            <span className="truncate font-mono text-ui-subhead text-ink-2">
                              {capability.name}
                            </span>
                          </div>
                          <span className="line-clamp-2 text-ui-subhead text-ink-2">
                            {i18nT(capability.description)}
                          </span>
                        </div>
                        {capability.lockedReason ? (
                          <span className="flex shrink-0 items-center gap-1 rounded-full bg-fill px-2 py-1 text-ui-subhead text-ink-2">
                            <Lock aria-hidden="true" className="size-4" />
                            {i18nT('settings.permanent')}
                          </span>
                        ) : (
                          <Switch
                            checked={capability.enabled}
                            disabled={busy || ptc?.enabled === false}
                            label={i18nT(capability.label)}
                            onChange={(next) =>
                              void run(() =>
                                capabilitiesClient.setBuiltinCapability({
                                  name: capability.name,
                                  enabled: next,
                                }),
                              )
                            }
                          />
                        )}
                      </div>
                    ))}
                    {group.id === 'subagent' &&
                      group.items.some((item) => item.name === 'task' && item.enabled) && (
                        <SubagentLimit />
                      )}
                  </SettingsGroup>
                );
              })}
            </div>
          )}
          {list.error && <ErrorText>{errorMessage(list.error)}</ErrorText>}
          {searchOpen && <SearchConfigDialog onClose={() => setSearchOpen(false)} />}
        </>
      )}
    </div>
  );
}
