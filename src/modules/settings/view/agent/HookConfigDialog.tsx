import {
  EllipsisHorizontalIcon,
  ArrowDownTrayIcon,
  ArrowUpTrayIcon,
  PencilSquareIcon,
  CommandLineIcon,
  ChevronRightIcon,
} from '@heroicons/react/24/outline';
import { hookEvents } from '../../../../core/protocol/hook-preferences';
import type { HookEdit, HookFileDefinition } from '../../../../core/protocol/hook-file-settings';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '../../../../ui/Select';
import { Field } from '../../../../ui/Field';
import { Input } from '../../../../ui/Input';
import { IconButton } from '../../../../ui/IconButton';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '../../../../ui/DropdownMenu';
import type { HookRule } from '../../../../core/protocol/hook-preferences';
import { HookTransfer, type HookTransferProps } from './HookTransfer';
import { HookVersions } from './HookVersions';
import { HookDraftReview } from './HookDraftReview';
import type { HookDraft } from '../../../../core/protocol/hook-file-settings';
import { HookPermissions } from './HookPermissions';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { t } from '../../../../core/protocol/i18n';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogClose,
  DialogFooter,
  DialogDescription,
} from '../../../../ui/Dialog';
import { Button } from '../../../../ui/Button';
import { Textarea } from '../../../../ui/Textarea';
import { Switch } from '../../../../ui/Switch';
import { SettingRow } from '../../../../ui/SettingRow';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { ErrorText } from '../../../../ui/Alert';
import { settingsClient } from '../client';

type Config = Awaited<ReturnType<typeof settingsClient.hookConfig>>;

type Page = 'rules' | 'source' | 'import' | 'export';

export function HookConfigDialog(
  props: HookTransferProps & {
    scopeLabel: string;
    close: () => void;
    editRule: (rule: HookRule) => void;
  },
) {
  const { scope, projectId = null, close, settings, scopeLabel, projects } = props;
  const hasFile = scope === 'global' || (scope === 'project' && !!projectId);
  const [page, setPage] = useState<Page>('rules');
  const [dialogBoundary, setDialogBoundary] = useState<HTMLDivElement | null>(null);
  const client = useQueryClient();
  const queryKey = ['settings', 'hook-config', projectId];
  const config = useQuery({
    queryKey,
    queryFn: () => settingsClient.hookConfig(projectId),
    enabled: hasFile,
    retry: false,
  });
  const [draft, setDraft] = useState<HookDraft | null>(null);
  const [rule, setRule] = useState<{
    revision: string;
    id?: string;
    repair?: string;
    definition: HookFileDefinition;
  }>();
  const [remove, setRemove] = useState<string>();
  const review = useMutation({
    mutationFn: (value: HookDraft) => settingsClient.reviewHookConfig(value),
    gcTime: 0,
  });
  const reviewed = review.variables === draft ? review.data : undefined;
  const update = useMutation({
    mutationFn: (change: Parameters<typeof settingsClient.updateHookConfig>[0]) =>
      settingsClient.updateHookConfig(change),
    onSuccess: (next: Config) => {
      client.setQueryData(queryKey, next);
      setDraft(null);
      setPage('rules');
      setRule(undefined);
      setRemove(undefined);
    },
    onError: () => {
      review.reset();
      void config.refetch();
    },
  });
  const data = hasFile ? config.data : undefined;
  const busy = props.busy || update.isPending || review.isPending;
  const revision = rule?.revision;
  const conflict = revision && data && revision !== data.revision;
  const edit = (change: HookEdit) => {
    if (data) update.mutate({ projectId, revision: data.revision, edit: change });
  };
  const error =
    update.error ??
    (hasFile ? config.error : null) ??
    (review.variables === draft ? review.error : undefined);

  const local = settings.rules.filter(
    (item) => item.scope === scope && (!projectId || item.projectId === projectId),
  );
  const total = local.length + (data?.entries.length ?? 0);
  const transferring = page === 'import' || page === 'export';
  const overview = page === 'rules' && !rule;
  const fileEditor = page === 'source' || !!rule;
  const back = () => {
    setPage('rules');
    setDraft(null);
    setRule(undefined);
    setRemove(undefined);
    review.reset();
    update.reset();
  };
  const transfer = (mode: 'import' | 'export') => {
    setPage(mode);
    setRemove(undefined);
  };
  const title =
    page === 'import'
      ? t('settings.hook_import')
      : page === 'export'
        ? t('settings.export')
        : fileEditor
          ? t(projectId ? 'settings.hook_project_file' : 'settings.hook_user_file')
          : t('settings.hook_configuration');
  const policy = t(projectId ? 'settings.hook_project_policy' : 'settings.hook_user_policy');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent ref={setDialogBoundary} size="lg" className="flex min-h-80 flex-col">
        <DialogHeader>
          <DialogTitle className="min-w-0 truncate" title={transferring ? undefined : scopeLabel}>
            {title}
            {!transferring && (projectId || !fileEditor) && ' · ' + scopeLabel}
          </DialogTitle>
          <DialogClose disabled={busy} />
        </DialogHeader>
        <DialogDescription className="sr-only">
          {page === 'import'
            ? t('settings.hook_transfer_hint')
            : page === 'export'
              ? t('settings.hook_export_hint')
              : fileEditor
                ? policy
                : t('settings.hooks_description')}
        </DialogDescription>
        {transferring ? (
          <HookTransfer
            {...props}
            file={data?.entries.length ? data : undefined}
            dialogBoundary={dialogBoundary}
            fileError={hasFile ? config.error : null}
            loading={hasFile && config.isPending}
            mode={page}
            back={back}
          />
        ) : (
          <>
            {overview && (
              <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => transfer('import')}
                >
                  <ArrowDownTrayIcon />
                  {t('settings.hook_import')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => transfer('export')}
                >
                  <ArrowUpTrayIcon />
                  {t('settings.export')}
                </Button>
                {data && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <IconButton
                        className="ml-auto"
                        aria-label={t('settings.hook_manage_more')}
                        title={t('settings.hook_manage_more')}
                        disabled={busy}
                      >
                        <EllipsisHorizontalIcon />
                      </IconButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" collisionBoundary={dialogBoundary}>
                      <DropdownMenuItem
                        onSelect={() => {
                          setRemove(undefined);
                          setPage('source');
                        }}
                      >
                        <PencilSquareIcon />
                        {t('settings.hook_source')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={!!data.diagnostics.length}
                        onSelect={() => {
                          setRemove(undefined);
                          setRule({
                            revision: data.revision,
                            definition: {
                              event: 'PreToolUse',
                              matcher: '',
                              handler: JSON.stringify(
                                { type: 'command', command: '', timeout: 5 },
                                null,
                                2,
                              ),
                            },
                          });
                        }}
                      >
                        <CommandLineIcon />
                        {t('settings.hook_add_to_file')}
                      </DropdownMenuItem>
                      {data.entries.length > 0 && (!projectId || data.allowedByFile) && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            disabled={!!data.diagnostics.length}
                            onSelect={() =>
                              edit({ type: 'setScopeEnabled', enabled: !data.enabled })
                            }
                          >
                            {t(data.enabled ? 'settings.disable' : 'settings.enable', {
                              value0: 'hooks.json',
                            })}
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            )}
            <div className="mt-3 grid min-h-0 flex-1 gap-3 overflow-y-auto p-1">
              {hasFile && config.isPending && <p>{t('settings.hook_loading')}</p>}
              {overview && (
                <>
                  {data && data.diagnostics.length > 0 && (
                    <Button
                      variant="link"
                      size="sm"
                      className="justify-self-start"
                      onClick={() => setPage('source')}
                    >
                      {t('settings.hook_file_issue')}
                    </Button>
                  )}
                  {total ? (
                    <SettingsGroup title={t('settings.hook_count', { value0: total })}>
                      {local.map((item) => (
                        <SettingRow
                          key={item.id}
                          settingId={'hook-config-' + item.id}
                          title={
                            <button
                              className="block w-full truncate text-start font-medium hover:underline"
                              type="button"
                              disabled={busy}
                              onClick={() => props.editRule(item)}
                            >
                              {item.name}
                            </button>
                          }
                          description={[
                            item.projectId &&
                              !projectId &&
                              (projects.get(item.projectId)?.name ??
                                t('settings.hook_project_missing')),
                            t('settings.hook_' + item.event.toLowerCase()),
                            t('settings.hook_' + item.action),
                            (!item.enabled || !settings.enabled) &&
                              t('settings.hook_step_disabled'),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        >
                          <IconButton
                            aria-label={t('settings.hook_edit') + ' ' + item.name}
                            disabled={busy}
                            onClick={() => props.editRule(item)}
                          >
                            <ChevronRightIcon />
                          </IconButton>
                        </SettingRow>
                      ))}
                      {data && (
                        <>
                          {' '}
                          {data.entries.map((entry, index) => (
                            <div key={entry.id}>
                              <SettingRow
                                settingId={'hook-file-' + entry.id}
                                title={
                                  <span className="flex min-w-0 items-center gap-2">
                                    <span className="truncate font-medium" title={entry.name}>
                                      {entry.name}
                                    </span>
                                    <span className="shrink-0 text-ui-subhead text-ink-2">
                                      {t('settings.hook_file_label')}
                                    </span>
                                  </span>
                                }
                                description={
                                  <>
                                    <span className="block break-all">
                                      {[
                                        t('settings.hook_' + entry.event.toLowerCase()),
                                        entry.matcher,
                                        entry.condition,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </span>
                                    <code className="block break-all text-ui-subhead">
                                      {entry.command}
                                      {entry.args.length ? ' ' + JSON.stringify(entry.args) : ''}
                                    </code>
                                    {entry.allowApproval && (
                                      <span>{t('settings.hook_allow_approval')}</span>
                                    )}
                                  </>
                                }
                              >
                                <div className="flex items-center gap-2">
                                  {remove === entry.id ? (
                                    <>
                                      <Button
                                        variant="secondary"
                                        size="sm"
                                        disabled={busy}
                                        onClick={() => setRemove(undefined)}
                                      >
                                        {t('settings.cancel')}
                                      </Button>
                                      <Button
                                        variant="destructive"
                                        size="sm"
                                        disabled={busy}
                                        onClick={() => edit({ type: 'delete', id: entry.id })}
                                      >
                                        {t('settings.hook_remove')}
                                      </Button>
                                    </>
                                  ) : (
                                    <>
                                      <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                          <IconButton
                                            aria-label={t('settings.hook_more', {
                                              value0: entry.name,
                                            })}
                                            disabled={busy || !!data.diagnostics.length}
                                          >
                                            <EllipsisHorizontalIcon />
                                          </IconButton>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent
                                          align="end"
                                          collisionBoundary={dialogBoundary}
                                        >
                                          <DropdownMenuItem
                                            onSelect={() =>
                                              setRule({
                                                revision: data.revision,
                                                id: entry.id,
                                                definition: entry.definition,
                                              })
                                            }
                                          >
                                            {t('settings.hook_edit')}
                                          </DropdownMenuItem>
                                          <DropdownMenuItem
                                            disabled={
                                              data.entries[index - 1]?.event !== entry.event
                                            }
                                            onSelect={() =>
                                              edit({ type: 'move', id: entry.id, direction: -1 })
                                            }
                                          >
                                            {t('settings.hook_up')}
                                          </DropdownMenuItem>
                                          <DropdownMenuItem
                                            disabled={
                                              data.entries[index + 1]?.event !== entry.event
                                            }
                                            onSelect={() =>
                                              edit({ type: 'move', id: entry.id, direction: 1 })
                                            }
                                          >
                                            {t('settings.hook_down')}
                                          </DropdownMenuItem>
                                          <DropdownMenuSeparator />
                                          <DropdownMenuItem
                                            variant="destructive"
                                            onSelect={() => setRemove(entry.id)}
                                          >
                                            {t('settings.hook_remove')}
                                          </DropdownMenuItem>
                                        </DropdownMenuContent>
                                      </DropdownMenu>
                                      {!projectId || (entry.enabled && data.allowedByFile) ? (
                                        <Switch
                                          label={entry.name}
                                          checked={
                                            data.enabled &&
                                            (projectId ? entry.trusted : entry.enabled)
                                          }
                                          disabled={busy}
                                          onChange={(enabled) =>
                                            !projectId
                                              ? edit({ type: 'setEnabled', id: entry.id, enabled })
                                              : update.mutate({
                                                  projectId,
                                                  revision: data.revision,
                                                  trust: { id: entry.id, enabled },
                                                })
                                          }
                                        />
                                      ) : (
                                        <span className="text-ui-subhead text-ink-2">
                                          {t(
                                            data.enabled && entry.enabled
                                              ? 'settings.hook_file_active'
                                              : 'settings.hook_file_paused',
                                          )}
                                        </span>
                                      )}
                                    </>
                                  )}
                                </div>
                              </SettingRow>
                              {entry.allowApproval && <HookPermissions ruleId={entry.id} />}
                            </div>
                          ))}
                        </>
                      )}
                    </SettingsGroup>
                  ) : (
                    !(hasFile && config.isPending) && (
                      <p className="grid h-full min-h-32 place-items-center rounded-card border border-dashed border-line-strong px-4 text-center text-ui-body text-ink-2">
                        {t('settings.hook_no_rules')}
                      </p>
                    )
                  )}
                  {!!data?.entries.length && <p className="text-ui-subhead text-ink-2">{policy}</p>}
                </>
              )}
              {fileEditor && data && (
                <>
                  {rule ? (
                    <div className="grid gap-3">
                      {!rule.repair && (
                        <>
                          <Field label={t('settings.hook_event')}>
                            <Select
                              value={rule.definition.event}
                              onValueChange={(value) => {
                                const event = hookEvents.find((name) => name === value);
                                if (event)
                                  setRule({ ...rule, definition: { ...rule.definition, event } });
                              }}
                            >
                              <SelectTrigger className="w-full">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent collisionBoundary={dialogBoundary}>
                                {hookEvents.map((event) => (
                                  <SelectItem key={event} value={event}>
                                    {event}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </Field>
                          <Field label={t('settings.hook_target')}>
                            <Input
                              value={rule.definition.matcher}
                              onChange={(event) =>
                                setRule({
                                  ...rule,
                                  definition: { ...rule.definition, matcher: event.target.value },
                                })
                              }
                            />
                          </Field>
                        </>
                      )}
                      <Field label={t('settings.hook_command')}>
                        <Textarea
                          rows={9}
                          className="font-mono"
                          spellCheck={false}
                          value={rule.definition.handler}
                          onChange={(event) =>
                            setRule({
                              ...rule,
                              definition: { ...rule.definition, handler: event.target.value },
                            })
                          }
                        />
                      </Field>
                    </div>
                  ) : (
                    <>
                      {!draft && (
                        <HookVersions
                          projectId={projectId}
                          revision={data.revision}
                          onRestore={(text) => {
                            const restored = {
                              projectId,
                              revision: data.revision,
                              base: data.text,
                              text,
                            };
                            setDraft(restored);
                            review.mutate(restored);
                          }}
                        />
                      )}
                      <Textarea
                        aria-label="hooks.json"
                        rows={10}
                        spellCheck={false}
                        className="font-mono"
                        value={draft?.text ?? data.text}
                        disabled={busy}
                        onChange={(event) => {
                          update.reset();
                          const text = event.target.value;
                          setDraft(
                            text === data.text
                              ? null
                              : {
                                  projectId,
                                  base: draft?.base ?? data.text,
                                  revision: draft?.revision ?? data.revision,
                                  text,
                                },
                          );
                        }}
                      />
                      {reviewed && <HookDraftReview review={reviewed} />}
                      {!draft && data.diagnostics.length > 0 && (
                        <ErrorText>{data.diagnostics.join('\n')}</ErrorText>
                      )}
                      {!draft &&
                        data.problems.map((problem) => (
                          <SettingRow
                            settingId={'hook-repair-' + problem.id}
                            key={problem.id}
                            title={problem.event}
                            description={problem.diagnostic}
                          >
                            {remove === problem.id ? (
                              <>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => setRemove(undefined)}
                                >
                                  {t('settings.cancel')}
                                </Button>
                                <Button
                                  variant="destructive"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() =>
                                    edit({ type: 'repair', id: problem.id, handler: null })
                                  }
                                >
                                  {t('settings.hook_remove')}
                                </Button>
                              </>
                            ) : (
                              <>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={busy}
                                  onClick={() =>
                                    setRule({
                                      revision: data.revision,
                                      repair: problem.id,
                                      definition: {
                                        event: problem.event,
                                        handler: problem.handler,
                                        matcher: problem.matcher,
                                      },
                                    })
                                  }
                                >
                                  {t('settings.hook_edit')}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => setRemove(problem.id)}
                                >
                                  {t('settings.hook_remove')}
                                </Button>
                              </>
                            )}
                          </SettingRow>
                        ))}
                    </>
                  )}
                  {conflict && <ErrorText>{t('settings.hook_conflict')}</ErrorText>}
                </>
              )}
              {error && <ErrorText>{errorMessage(error)}</ErrorText>}
            </div>
            {fileEditor && (
              <DialogFooter>
                <Button variant="secondary" disabled={busy} onClick={back}>
                  {t(draft || rule ? 'settings.hook_discard' : 'ui.back')}
                </Button>
                {(draft || rule) && (
                  <Button
                    variant="accent"
                    disabled={
                      busy ||
                      !!conflict ||
                      !!reviewed?.diagnostics.length ||
                      !!reviewed?.conflicts.length
                    }
                    onClick={() => {
                      if (rule?.repair)
                        edit({ type: 'repair', id: rule.repair, handler: rule.definition.handler });
                      else if (rule)
                        edit(
                          rule.id
                            ? { type: 'update', id: rule.id, definition: rule.definition }
                            : { type: 'create', definition: rule.definition },
                        );
                      else if (draft && reviewed)
                        update.mutate({
                          projectId,
                          revision: reviewed.revision,
                          text: reviewed.text,
                        });
                      else if (draft) review.mutate(draft);
                    }}
                  >
                    {t(
                      draft && !reviewed
                        ? 'settings.hook_review_changes'
                        : projectId
                          ? 'settings.save'
                          : 'settings.hook_confirm',
                    )}
                  </Button>
                )}
              </DialogFooter>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
