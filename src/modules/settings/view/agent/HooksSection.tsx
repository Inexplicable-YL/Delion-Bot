import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpIcon,
  ArrowDownIcon,
  ArrowPathIcon,
  PlusIcon,
  PencilIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import { t as i18nT, intlDateTimeFormat } from '../../../../core/protocol/i18n';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  availableHookActions,
  hookEvents,
  hookRuleSchema,
  matchesHook,
  type HookRule,
  type HookSettings,
} from '../../../../core/protocol/hook-preferences';
import { Button } from '../../../../ui/Button';
import { IconButton } from '../../../../ui/IconButton';
import { Input } from '../../../../ui/Input';
import { Field } from '../../../../ui/Field';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '../../../../ui/Dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../../ui/Select';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { SectionHeader } from '../../../../ui/SectionHeader';
import { Switch } from '../../../../ui/Switch';
import { ErrorText } from '../../../../ui/Alert';
import { importHookRules } from '../hook-import';
import { settingsClient } from '../client';

const label = (key: string) => i18nT('settings.hook_' + key.toLowerCase());
const settingsKey = ['settings', 'hooks'];
const historyKey = ['settings', 'hook-history'];

function Choice<T extends string>({
  title,
  value,
  options,
  change,
}: {
  title: string;
  value: T;
  options: readonly T[];
  change: (next: T) => void;
}) {
  return (
    <Field label={title}>
      <Select value={value} onValueChange={(choice) => change(choice as T)}>
        <SelectTrigger aria-label={title} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((item) => (
            <SelectItem key={item} value={item}>
              {item === 'powershell' ? 'PowerShell' : item === 'bash' ? 'Bash' : label(item)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

function HookEditor({
  initial,
  close,
  save,
  busy,
  error,
}: {
  initial: HookRule;
  close: () => void;
  save: (rule: HookRule) => void;
  busy: boolean;
  error: Error | null;
}) {
  const [draft, setDraft] = useState(initial);
  const [sample, setSample] = useState({ target: '', input: '' });
  const patch = (values: Partial<HookRule>) => setDraft({ ...draft, ...values });
  const actions = availableHookActions(draft.event);
  const parsed = hookRuleSchema.safeParse(draft);
  const textarea =
    'w-full rounded-control bg-field px-3 py-2 text-ui-body text-ink shadow-hairline focus-visible:shadow-focus';
  const command = draft.action === 'command';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent size="lg" className="flex min-h-0 flex-col">
        <DialogHeader>
          <DialogTitle>{label(initial.name ? 'edit' : 'new')}</DialogTitle>
        </DialogHeader>
        <DialogDescription>{i18nT('settings.hooks_description')}</DialogDescription>
        <div className="grid min-h-0 gap-4 overflow-y-auto p-1">
          <Field label={i18nT('settings.name')}>
            <Input
              maxLength={100}
              value={draft.name}
              onChange={(event) => patch({ name: event.target.value })}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Choice
              title={label('event')}
              options={hookEvents}
              value={draft.event}
              change={(event) =>
                patch({
                  event,
                  ...(!availableHookActions(event).includes(draft.action) && {
                    action: 'notice',
                    value: '',
                  }),
                })
              }
            />
            <Choice
              title={label('action')}
              options={actions}
              value={draft.action}
              change={(action) => patch({ action, value: '' })}
            />
          </div>
          {command && (
            <Choice
              title={label('shell')}
              options={['native', 'bash', 'powershell', 'exec'] as const}
              value={draft.shell}
              change={(shell) => patch({ shell })}
            />
          )}
          <Field label={label(command ? 'command' : 'value')}>
            <textarea
              className={textarea}
              rows={3}
              maxLength={8192}
              value={draft.value}
              onChange={(event) => patch({ value: event.target.value })}
            />
          </Field>
          {command && (
            <>
              {draft.shell === 'exec' && (
                <Field label={label('args')}>
                  <textarea
                    className={textarea}
                    rows={2}
                    value={draft.args.join('\n')}
                    onChange={(event) =>
                      patch({ args: event.target.value ? event.target.value.split('\n') : [] })
                    }
                  />
                </Field>
              )}
              <Field label={label('timeout')}>
                <Input
                  type="number"
                  min={1}
                  max={120}
                  value={draft.timeout || ''}
                  onChange={(event) => patch({ timeout: Number(event.target.value) })}
                />
              </Field>
              {actions.includes('block') && (
                <div className="flex items-center justify-between gap-3 text-ui-body">
                  {label('fail_closed')}
                  <Switch
                    label={label('fail_closed')}
                    checked={draft.onError === 'block'}
                    onChange={(checked) => patch({ onError: checked ? 'block' : 'skip' })}
                  />
                </div>
              )}
            </>
          )}
          <Field label={label('directory')} hint={label('directory_hint')}>
            <Input
              value={draft.directory}
              onChange={(event) => patch({ directory: event.target.value })}
            />
          </Field>
          <Field label={label('target')} hint={label('target_hint')}>
            <Input
              placeholder="*"
              value={draft.matcher}
              onChange={(event) => patch({ matcher: event.target.value })}
            />
          </Field>
          <Field label={label('condition')} hint={label('condition_hint')}>
            <Input
              placeholder="*"
              value={draft.condition}
              onChange={(event) => patch({ condition: event.target.value })}
            />
          </Field>
          <details className="text-ui-body">
            <summary className="cursor-pointer">{label('preview')}</summary>
            <div className="grid gap-2 pt-3">
              <p className="text-ui-subhead text-ink-2">{label('preview_hint')}</p>
              <Input
                aria-label={label('target')}
                placeholder={label('target')}
                value={sample.target}
                onChange={(event) => setSample({ ...sample, target: event.target.value })}
              />
              <Input
                aria-label={label('sample')}
                placeholder={label('sample')}
                value={sample.input}
                onChange={(event) => setSample({ ...sample, input: event.target.value })}
              />
              <output>
                {label(matchesHook(draft, sample.target, sample.input) ? 'match' : 'miss')}
              </output>
            </div>
          </details>
        </div>
        {command && <p className="text-ui-subhead text-ink-2">{label('trust')}</p>}
        {error ? (
          <ErrorText>{errorMessage(error)}</ErrorText>
        ) : (
          !parsed.success && draft.name && draft.value && <ErrorText>{label('invalid')}</ErrorText>
        )}
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={close}>
            {i18nT('settings.cancel')}
          </Button>
          <Button
            variant="accent"
            disabled={busy || !parsed.success}
            onClick={() => {
              if (parsed.success) save(parsed.data);
            }}
          >
            {command ? label('confirm') : i18nT('settings.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function HooksSection() {
  const client = useQueryClient();
  const settings = useQuery({ queryKey: settingsKey, queryFn: () => settingsClient.hooks() });
  const history = useQuery({ queryKey: historyKey, queryFn: () => settingsClient.hookHistory() });
  const [transfer, setTransfer] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [editing, setEditing] = useState<HookRule | null>(null);
  const [removing, setRemoving] = useState<HookRule | 'history' | null>(null);
  const update = useMutation({
    mutationFn: (next: HookSettings) => settingsClient.setHooks(next),
    onSuccess: (next) => {
      client.setQueryData(settingsKey, next);
      setTransfer(null);
      setEditing(null);
      setRemoving(null);
    },
  });
  const clear = useMutation({
    mutationFn: () => settingsClient.clearHookHistory(),
    onSuccess: () => {
      client.setQueryData(historyKey, []);
      setRemoving(null);
    },
  });
  const busy = update.isPending || clear.isPending;
  const error = update.error ?? clear.error;
  if (settings.error) return <ErrorText>{errorMessage(settings.error)}</ErrorText>;
  if (!settings.data) return <p>{label('loading')}</p>;
  const { enabled, rules } = settings.data;
  const save = (rule: HookRule) =>
    update.mutate({
      enabled,
      rules: rules.some((item) => item.id === rule.id)
        ? rules.map((item) => (item.id === rule.id ? rule : item))
        : [...rules, rule],
    });
  const move = (index: number, delta: number) => {
    const reordered = [...rules];
    reordered.splice(index + delta, 0, ...reordered.splice(index, 1));
    update.mutate({ enabled, rules: reordered });
  };
  const date = intlDateTimeFormat({
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
  return (
    <div className="grid min-w-0 gap-8">
      <SectionHeader
        title={i18nT('settings.hooks')}
        description={i18nT('settings.hooks_description')}
      />
      <div className="flex items-center justify-between gap-3 text-ui-body">
        {label('enabled')}
        <Switch
          label={label('enabled')}
          checked={enabled}
          disabled={busy}
          onChange={(value) => update.mutate({ enabled: value, rules })}
        />
      </div>
      <SettingsGroup
        title={label('rules')}
        action={
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setInvalid(false);
                update.reset();
                setTransfer('');
              }}
            >
              {label('transfer')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || rules.length >= 128}
              onClick={() => {
                update.reset();
                setEditing({
                  id: crypto.randomUUID(),
                  enabled: true,
                  name: '',
                  event: 'Stop',
                  action: 'notice',
                  value: '',
                  directory: '',
                  matcher: '',
                  condition: '',
                  shell: 'native',
                  args: [],
                  timeout: 10,
                  onError: 'skip',
                });
              }}
            >
              <PlusIcon />
              {label('new')}
            </Button>
          </div>
        }
      >
        {!rules.length && <p className="py-4 text-ui-body text-ink-2">{label('empty')}</p>}
        {rules.map((rule, index) => (
          <div key={rule.id} className="flex flex-wrap items-center gap-3 py-3">
            <div className="min-w-0 flex-1 basis-40">
              <p className="truncate text-ui-body text-ink" title={rule.name}>
                {rule.name}
              </p>
              <p className="truncate text-ui-subhead text-ink-2">
                {[label(rule.event), rule.matcher, label(rule.action), rule.directory]
                  .filter(Boolean)
                  .join(' \u00b7 ')}
              </p>
            </div>
            <div className="flex items-center gap-1">
              <IconButton
                aria-label={label('up')}
                disabled={busy || !index}
                onClick={() => move(index, -1)}
              >
                <ArrowUpIcon />
              </IconButton>
              <IconButton
                aria-label={label('down')}
                disabled={busy || index === rules.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDownIcon />
              </IconButton>
              <IconButton
                aria-label={label('edit')}
                disabled={busy}
                onClick={() => {
                  update.reset();
                  setEditing(rule);
                }}
              >
                <PencilIcon />
              </IconButton>
              <IconButton
                aria-label={label('remove')}
                disabled={busy}
                onClick={() => setRemoving(rule)}
              >
                <TrashIcon />
              </IconButton>
              <Switch
                label={rule.name}
                disabled={busy}
                checked={rule.enabled}
                onChange={(value) => {
                  if (value && rule.action === 'command') setEditing({ ...rule, enabled: true });
                  else save({ ...rule, enabled: value });
                }}
              />
            </div>
          </div>
        ))}
      </SettingsGroup>
      {error && !editing && !removing && <ErrorText>{errorMessage(error)}</ErrorText>}
      <SettingsGroup
        title={label('history')}
        action={
          <div className="flex items-center gap-2">
            <IconButton
              aria-label={label('refresh')}
              disabled={history.isFetching}
              onClick={() => void history.refetch()}
            >
              <ArrowPathIcon />
            </IconButton>
            <IconButton
              aria-label={label('clear')}
              disabled={busy || !history.data?.length}
              onClick={() => setRemoving('history')}
            >
              <TrashIcon />
            </IconButton>
          </div>
        }
      >
        {history.error && <ErrorText>{errorMessage(history.error)}</ErrorText>}
        {history.data?.length === 0 && (
          <p className="py-4 text-ui-body text-ink-2">{label('no_history')}</p>
        )}
        {history.data?.map((run, index) => (
          <div
            key={`${run.at}-${index}`}
            className="grid min-w-0 gap-1 py-3 text-ui-subhead text-ink-2"
          >
            <div className="flex flex-wrap justify-between gap-2">
              <span className="truncate text-ui-body text-ink">{run.name}</span>
              <span>{label('status_' + run.status)}</span>
            </div>
            <span title={run.sessionId}>
              {[label(run.event), date.format(run.at), `${run.duration} ms`].join(' \u00b7 ')}
            </span>
            {run.message && <p className="whitespace-pre-wrap break-words">{run.message}</p>}
          </div>
        ))}
      </SettingsGroup>
      {transfer !== null && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setTransfer(null);
          }}
        >
          <DialogContent size="lg">
            <DialogHeader>
              <DialogTitle>{label('transfer')}</DialogTitle>
            </DialogHeader>
            <DialogDescription>{label('transfer_hint')}</DialogDescription>
            <textarea
              aria-label={label('transfer')}
              rows={10}
              className="w-full rounded-control bg-field px-3 py-2 text-ui-body text-ink shadow-hairline focus-visible:shadow-focus"
              value={transfer}
              onChange={(event) => {
                setInvalid(false);
                setTransfer(event.target.value);
              }}
            />
            {invalid && <ErrorText>{label('bad_document')}</ErrorText>}
            {update.error && <ErrorText>{errorMessage(update.error)}</ErrorText>}
            <DialogFooter>
              <Button
                disabled={busy || !rules.length || !!transfer}
                variant="ghost"
                onClick={() => setTransfer(JSON.stringify(settings.data, null, 2))}
              >
                {label('export')}
              </Button>
              <Button disabled={busy} variant="secondary" onClick={() => setTransfer(null)}>
                {i18nT('settings.cancel')}
              </Button>
              <Button
                variant="accent"
                disabled={busy || !transfer.trim()}
                onClick={() => {
                  try {
                    const imported = importHookRules(transfer, window.nisyro?.platform === 'win32');
                    if (!imported.length || rules.length + imported.length > 128) {
                      setInvalid(true);
                      return;
                    }
                    update.mutate({ enabled, rules: [...rules, ...imported] });
                  } catch {
                    setInvalid(true);
                  }
                }}
              >
                {label('import')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {editing && (
        <HookEditor
          initial={editing}
          close={() => setEditing(null)}
          save={save}
          busy={busy}
          error={update.error}
        />
      )}
      {removing && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setRemoving(null);
          }}
        >
          <DialogContent size="sm">
            <DialogHeader>
              <DialogTitle>
                {removing === 'history'
                  ? label('erase')
                  : i18nT('settings.hook_delete', { value0: removing.name })}
              </DialogTitle>
            </DialogHeader>
            <DialogDescription>{label('irreversible')}</DialogDescription>
            {error && <ErrorText>{errorMessage(error)}</ErrorText>}
            <DialogFooter>
              <Button variant="secondary" disabled={busy} onClick={() => setRemoving(null)}>
                {i18nT('settings.cancel')}
              </Button>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() =>
                  removing === 'history'
                    ? clear.mutate()
                    : update.mutate({
                        enabled,
                        rules: rules.filter((rule) => rule.id !== removing.id),
                      })
                }
              >
                {label('remove')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
