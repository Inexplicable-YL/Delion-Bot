import { EllipsisHorizontalIcon } from '@heroicons/react/24/outline';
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
import { SegmentedControl } from '../../../../ui/SegmentedControl';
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

export function HookConfigDialog(props: HookTransferProps) {
  const { scope, projectId = null, close } = props;
  const hasFile = scope === 'global' || (scope === 'project' && !!projectId);
  const [page, setPage] = useState<'file' | 'transfer'>(hasFile ? 'file' : 'transfer');
  const showFile = page === 'file';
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
      setRule(undefined);
      setRemove(undefined);
    },
    onError: () => {
      review.reset();
      void config.refetch();
    },
  });
  const data = config.data;
  const busy = props.busy || update.isPending || review.isPending;
  const revision = rule?.revision;
  const conflict = revision && data && revision !== data.revision;
  const edit = (change: HookEdit) => {
    if (data) update.mutate({ projectId, revision: data.revision, edit: change });
  };
  const error =
    update.error ?? config.error ?? (review.variables === draft ? review.error : undefined);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent size="lg" className="flex min-h-0 flex-col">
        <DialogHeader>
          <DialogTitle>
            {t(hasFile ? 'settings.hook_configuration' : 'settings.hook_transfer')}
          </DialogTitle>
          <DialogClose disabled={busy} />
        </DialogHeader>
        {hasFile && (
          <SegmentedControl
            className="mt-3 shrink-0 self-start"
            aria-label={t('settings.hook_configuration')}
            options={['file', 'transfer'] as const}
            labels={{
              file: t(projectId ? 'settings.hook_project_file' : 'settings.hook_user_file'),
              transfer: t('settings.hook_transfer'),
            }}
            value={page}
            onChange={(next) => {
              if (!busy) setPage(next);
            }}
          />
        )}
        <DialogDescription>
          {showFile
            ? t(projectId ? 'settings.hook_project_policy' : 'settings.hook_user_policy')
            : t('settings.hook_transfer_hint')}
        </DialogDescription>
        <HookTransfer
          {...props}
          active={!showFile}
          onImported={() => {
            if (draft || rule) setPage('file');
            else close();
          }}
        />
        {showFile && (
          <>
            <div className="mt-3 grid min-h-0 gap-3 overflow-y-auto p-1">
              {config.isPending && <p>{t('settings.hook_loading')}</p>}
              {data && (
                <>
                  <p className="break-all text-ui-subhead text-ink-2">{data.path}</p>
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
                              <SelectTrigger>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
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
                      <details open={!!draft || !!data.diagnostics.length}>
                        <summary className="cursor-pointer text-ui-body">hooks.json</summary>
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
                      </details>
                      {reviewed && <HookDraftReview review={reviewed} />}
                      {!draft && !data.diagnostics.length && (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() =>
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
                              })
                            }
                          >
                            {t('settings.hook_new')}
                          </Button>
                          {data.entries.length > 0 && (!projectId || data.allowedByFile) && (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() =>
                                edit({ type: 'setScopeEnabled', enabled: !data.enabled })
                              }
                            >
                              {t(data.enabled ? 'settings.disable' : 'settings.enable', {
                                value0: 'hooks.json',
                              })}
                            </Button>
                          )}
                        </div>
                      )}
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
                      {!draft && data.entries.length > 0 && (
                        <SettingsGroup
                          title={t('settings.hook_count', { value0: data.entries.length })}
                        >
                          {data.entries.map((entry, index) => (
                            <div key={entry.id}>
                              <SettingRow
                                settingId={'hook-file-' + entry.id}
                                title={entry.name}
                                description={
                                  <>
                                    <span className="block break-all">
                                      {[
                                        entry.event,
                                        entry.matcher,
                                        entry.condition,
                                        entry.shell,
                                        entry.format,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </span>
                                    <code className="block whitespace-pre-wrap break-all">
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
                                        <DropdownMenuContent align="end">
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
                        </SettingsGroup>
                      )}
                    </>
                  )}
                  {conflict && <ErrorText>{t('settings.hook_conflict')}</ErrorText>}
                </>
              )}
              {error && <ErrorText>{errorMessage(error)}</ErrorText>}
            </div>
            <DialogFooter>
              {(draft || rule) && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setDraft(null);
                    setRule(undefined);
                    update.reset();
                  }}
                >
                  {t('settings.hook_discard')}
                </Button>
              )}
              <Button variant="secondary" disabled={busy} onClick={close}>
                {t('settings.cancel')}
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
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
