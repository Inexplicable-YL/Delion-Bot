import { HookPermissions } from './HookPermissions';
import { useState } from 'react';
import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpIcon,
  ArrowDownIcon,
  ArrowPathIcon,
  PlusIcon,
  EllipsisHorizontalIcon,
  ClockIcon,
  ChevronDownIcon,
  FolderIcon,
  BellIcon,
  CommandLineIcon,
  ChatBubbleLeftEllipsisIcon,
  NoSymbolIcon,
  ShieldCheckIcon,
  PencilSquareIcon,
  ArrowLeftIcon,
  ClipboardDocumentIcon,
  DocumentTextIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import { t as i18nT, intlDateTimeFormat } from '../../../../core/protocol/i18n';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  availableHookActions,
  hookEvents,
  hookFormats,
  hookRuleSchema,
  hookScopes,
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
  DialogClose,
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
import { SettingRow } from '../../../../ui/SettingRow';
import { Switch } from '../../../../ui/Switch';
import { SectionHeader } from '../../../../ui/SectionHeader';
import { SearchInput } from '../../../../ui/SearchInput';
import { ToggleChip } from '../../../../ui/ToggleChip';
import { SegmentedControl } from '../../../../ui/SegmentedControl';
import { Textarea } from '../../../../ui/Textarea';
import { HookIcon } from '../../../../ui/HookIcon';
import { EmptyState } from '../../../../ui/EmptyState';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  useAfterMenuClose,
} from '../../../../ui/DropdownMenu';
import { ErrorText } from '../../../../ui/Alert';
import type { WorkspaceEntry } from '../../../workspace/contract';
import { useWorkspaceStore } from '../../../workspace/view';
import { HookPreview } from './HookPreview';
import { HookConfigDialog } from './HookConfigDialog';
import { HookTransfer } from './HookTransfer';
import { capabilitiesClient, settingsClient } from '../client';

const label = (key: string) => i18nT('settings.hook_' + key.toLowerCase());
const settingsKey = ['settings', 'hooks'];
const historyKey = ['settings', 'hook-history'];
const actionIcons = {
  notice: BellIcon,
  command: CommandLineIcon,
  context: ChatBubbleLeftEllipsisIcon,
  block: NoSymbolIcon,
  ask: ShieldCheckIcon,
};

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

function ToolMatcher({ matcher, change }: { matcher: string; change: (matcher: string) => void }) {
  const tools = useQuery({
    queryKey: ['capabilities', 'builtin'],
    queryFn: () => capabilitiesClient.listBuiltinCapabilities(),
  });
  const targets = matcher
    .split('|')
    .map((target) => target.trim())
    .filter(Boolean);
  return (
    <div className="relative grid gap-2">
      <Field label={label('target')}>
        <Input
          className="pe-10"
          placeholder={label('pick_tools')}
          value={matcher}
          onChange={(event) => change(event.target.value)}
        />
      </Field>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            disabled={!tools.data?.length}
            className="absolute end-1 bottom-0"
            aria-label={label('pick_tools')}
          >
            <ChevronDownIcon />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {tools.data?.map(({ name: tool }) => (
            <DropdownMenuCheckboxItem
              key={tool}
              checked={targets.some((target) => target.toLowerCase() === tool)}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) =>
                change(
                  (checked
                    ? [...targets.filter((target) => target !== '*'), tool]
                    : targets.filter((target) => target.toLowerCase() !== tool)
                  ).join('|'),
                )
              }
            >
              {tool}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function ProjectMenu({
  projects,
  value,
  change,
  allowAll = false,
}: {
  projects: ReadonlyMap<string, WorkspaceEntry>;
  value?: string;
  change: (projectId: string | undefined) => void;
  allowAll?: boolean;
}) {
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of projects.values()) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return (
    <DropdownMenuContent align="start" className="w-64">
      <DropdownMenuRadioGroup value={value} onValueChange={(id) => change(id || undefined)}>
        {allowAll && (
          <>
            <DropdownMenuRadioItem value="">{label('all_projects')}</DropdownMenuRadioItem>
            {projects.size > 0 && <DropdownMenuSeparator />}
          </>
        )}
        {Array.from(projects.values(), (entry) => (
          <DropdownMenuRadioItem
            key={entry.id}
            value={entry.id}
            textValue={entry.name}
            title={entry.path}
            className="py-2"
          >
            <FolderIcon aria-hidden />
            <span className="grid min-w-0 gap-0.5">
              <span className="truncate">{entry.name}</span>
              {duplicates.has(entry.name) && entry.path && (
                <span className="break-all text-ui-subhead text-ink-2">{entry.path}</span>
              )}
            </span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      {!projects.size && <DropdownMenuItem disabled>{label('no_projects')}</DropdownMenuItem>}
    </DropdownMenuContent>
  );
}

function HookEditor({
  initial,
  projects,
  close,
  save,
  busy,
  error,
}: {
  initial: HookRule;
  projects: ReadonlyMap<string, WorkspaceEntry>;
  close: () => void;
  save: (rule: HookRule) => void;
  busy: boolean;
  error: Error | null;
}) {
  const [draft, setDraft] = useState(initial);
  const patch = (values: Partial<HookRule>) => setDraft({ ...draft, ...values });
  const actions = availableHookActions(draft.event);
  const parsed = hookRuleSchema.safeParse(draft);
  const command = draft.action === 'command';
  const project = draft.projectId ? projects.get(draft.projectId) : undefined;
  const missingProject = draft.scope === 'project' && !project;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent size="lg" aria-describedby={undefined} className="flex min-h-0 flex-col">
        <DialogHeader>
          <DialogTitle>{label(initial.name ? 'edit' : 'new')}</DialogTitle>
          <DialogClose disabled={busy} />
        </DialogHeader>
        <div className="mt-3 grid min-h-0 gap-4 overflow-y-auto p-1">
          <Field label={label('name')}>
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
          {['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].includes(draft.event) ? (
            <ToolMatcher matcher={draft.matcher} change={(matcher) => patch({ matcher })} />
          ) : (
            <Field label={label('target')} hint={label('target_hint')}>
              <Input
                placeholder="*"
                value={draft.matcher}
                onChange={(event) => patch({ matcher: event.target.value })}
              />
            </Field>
          )}
          <Field label={label('condition')}>
            <Input
              placeholder={label('condition_hint')}
              value={draft.condition}
              onChange={(event) => patch({ condition: event.target.value })}
            />
          </Field>
          <Field label={label(command ? 'command' : 'value')}>
            <Textarea
              rows={3}
              placeholder={command ? label('command_hint') : undefined}
              maxLength={8192}
              value={draft.value}
              onChange={(event) => patch({ value: event.target.value })}
            />
          </Field>
          {!initial.name && !draft.value && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-ui-subhead text-ink-2">{label('examples')}</span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  patch({
                    name: draft.name || label('block_writes'),
                    event: 'PreToolUse',
                    matcher: 'write|edit',
                    condition: '',
                    action: 'block',
                    value: label('writes_reason'),
                  })
                }
              >
                {label('block_writes')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  patch({
                    name: draft.name || label('ask_push'),
                    event: 'PreToolUse',
                    matcher: 'command',
                    condition: 'git push*',
                    action: 'ask',
                    value: label('push_reason'),
                  })
                }
              >
                {label('ask_push')}
              </Button>
            </div>
          )}
          <details
            className="border-t border-line pt-2 text-ui-body"
            open={Boolean(
              initial.directory ||
              (initial.action === 'command' &&
                (initial.shell !== 'native' ||
                  initial.timeout !== 10 ||
                  initial.allowApproval ||
                  initial.format ||
                  initial.onError !== 'skip')),
            )}
          >
            <summary className="cursor-pointer rounded-control py-1 text-ink focus-visible:shadow-focus">
              {label('filters')}
            </summary>
            <div className="grid gap-4 pt-3">
              <Field label={label('directory')} hint={label('directory_hint')}>
                <Input
                  value={draft.directory}
                  onChange={(event) => patch({ directory: event.target.value })}
                />
              </Field>
              {command && (
                <Choice
                  title={label('shell')}
                  options={['native', 'bash', 'powershell', 'exec'] as const}
                  value={draft.shell}
                  change={(shell) => patch({ shell })}
                />
              )}
              {command && (
                <>
                  <Choice
                    title={label('format')}
                    options={hookFormats}
                    value={draft.format ?? 'native'}
                    change={(format) => patch({ format })}
                  />
                  {draft.shell === 'exec' && (
                    <Field label={label('args')}>
                      <Textarea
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
                  {(draft.event === 'PreToolUse' || draft.event === 'PermissionRequest') && (
                    <SettingRow
                      settingId="hook-approval"
                      title={label('allow_approval')}
                      description={label('approval_hint')}
                    >
                      <Switch
                        label={label('allow_approval')}
                        checked={draft.allowApproval === true}
                        onChange={(allowApproval) => patch({ allowApproval })}
                      />
                    </SettingRow>
                  )}
                  {initial.allowApproval && <HookPermissions ruleId={initial.id} />}
                  {actions.includes('block') && (
                    <Choice
                      title={label('on_error')}
                      options={['skip', 'block'] as const}
                      value={draft.onError}
                      change={(onError) => patch({ onError })}
                    />
                  )}
                </>
              )}
              <HookPreview rule={draft} valid={parsed.success && !missingProject} />
            </div>
          </details>
        </div>
        {command && <p className="mt-3 text-ui-subhead text-ink-2">{label('trust')}</p>}
        {error ? (
          <ErrorText>{errorMessage(error)}</ErrorText>
        ) : (
          !missingProject &&
          !parsed.success &&
          draft.name &&
          draft.value && <ErrorText>{label('invalid')}</ErrorText>
        )}
        <DialogFooter className="items-center">
          <div
            className="me-auto flex min-w-0 flex-wrap items-center gap-1.5"
            role="group"
            aria-label={label('scope')}
          >
            <span className="me-1 text-ui-subhead text-ink-2">{label('scope')}</span>
            {hookScopes.map((scope) =>
              scope === 'project' ? (
                <DropdownMenu key={scope}>
                  <DropdownMenuTrigger asChild>
                    <ToggleChip
                      pressed={draft.scope === scope}
                      className="inline-flex min-w-0 items-center gap-1"
                      title={
                        project?.path ?? label(draft.projectId ? 'project_missing' : 'pick_project')
                      }
                    >
                      <span className="max-w-28 truncate">
                        {project?.name ?? label(missingProject ? 'pick_project' : scope)}
                      </span>
                      <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
                    </ToggleChip>
                  </DropdownMenuTrigger>
                  <ProjectMenu
                    projects={projects}
                    value={draft.projectId}
                    change={(projectId) => patch({ scope, projectId })}
                  />
                </DropdownMenu>
              ) : (
                <ToggleChip
                  key={scope}
                  pressed={draft.scope === scope}
                  onClick={() => patch({ scope, projectId: undefined })}
                >
                  {label(scope)}
                </ToggleChip>
              ),
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" disabled={busy} onClick={close}>
              {i18nT('settings.cancel')}
            </Button>
            <Button
              variant="accent"
              disabled={busy || missingProject || !parsed.success}
              onClick={() => {
                if (parsed.success) save(parsed.data);
              }}
            >
              {command ? label('confirm') : i18nT('settings.save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function HooksSection() {
  const client = useQueryClient();
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  const projects = new Map(
    entries
      .filter((entry) => entry.kind === 'project' && !entry.remoteId)
      .map((entry) => [entry.id, entry]),
  );
  const settings = useQuery({ queryKey: settingsKey, queryFn: () => settingsClient.hooks() });
  const [tab, setTab] = useState<'rules' | 'history'>('rules');
  const [scope, setScope] = useState<HookRule['scope']>('global');
  const [selectedId, setSelectedId] = useState<string>();
  const [search, setSearch] = useState('');
  const selectedProject = scope === 'project' && selectedId ? projects.get(selectedId) : undefined;
  const projectId = selectedProject?.id;
  const menu = useAfterMenuClose();
  const [historySearch, setHistorySearch] = useState('');
  const history = useInfiniteQuery({
    queryKey: [...historyKey, historySearch],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      settingsClient.hookAudit({ search: historySearch, cursor: pageParam }),
    getNextPageParam: (page) => page.cursor,
    enabled: tab === 'history',
  });
  const [config, setConfig] = useState<string | null>();
  const [transfer, setTransfer] = useState(false);
  const [editing, setEditing] = useState<HookRule | null>(null);
  const [removing, setRemoving] = useState<HookRule | 'history' | null>(null);
  const update = useMutation({
    mutationFn: (next: HookSettings) => settingsClient.setHooks(next),
    onSuccess: (next) => {
      client.setQueryData(settingsKey, next);
      if (editing) {
        const saved = next.rules.find((rule) => rule.id === editing.id);
        if (saved) {
          setScope(saved.scope);
          setSelectedId(saved.projectId);
          setSearch('');
        }
      }
      setTransfer(false);
      setEditing(null);
      setRemoving(null);
    },
  });
  const clear = useMutation({
    mutationFn: () => settingsClient.clearHookHistory(),
    onSuccess: () => {
      void client.resetQueries({ queryKey: historyKey });
      setRemoving(null);
    },
  });
  const busy = update.isPending || clear.isPending;
  const error = update.error ?? clear.error;
  if (settings.error) return <ErrorText>{errorMessage(settings.error)}</ErrorText>;
  if (!settings.data) return <p>{label('loading')}</p>;
  const rules = settings.data.enabled
    ? settings.data.rules
    : settings.data.rules.map((rule) => ({ ...rule, enabled: false }));
  const query = search.trim().toLowerCase();
  const visible = rules.filter((rule) => {
    if (rule.scope !== scope || (projectId && rule.projectId !== projectId)) return false;
    if (!query) return true;
    return [
      rule.name,
      rule.event,
      label(rule.event),
      label(rule.action),
      rule.matcher,
      rule.condition,
      rule.directory,
      rule.projectId && projects.get(rule.projectId)?.name,
    ].some((value) => value?.toLowerCase().includes(query));
  });
  const groupByProject = scope === 'project' && !projectId;
  const groups = new Map<string | undefined, HookRule[]>();
  for (const rule of visible) {
    const id = groupByProject ? rule.projectId : undefined;
    const group = groups.get(id);
    if (group) group.push(rule);
    else groups.set(id, [rule]);
  }
  const persist = (rules: HookRule[]) => update.mutate({ enabled: true, rules });
  const save = (rule: HookRule) =>
    persist(
      rules.some((item) => item.id === rule.id)
        ? rules.map((item) => (item.id === rule.id ? rule : item))
        : [...rules, rule],
    );
  const move = (group: HookRule[], index: number, delta: number) => {
    const reordered = [...rules];
    const from = rules.indexOf(group[index]!);
    const to = rules.indexOf(group[index + delta]!);
    [reordered[from], reordered[to]] = [rules[to]!, rules[from]!];
    persist(reordered);
  };
  const add = (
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
          event: 'PreToolUse',
          scope,
          projectId,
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
  );
  const date = intlDateTimeFormat({
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
  return (
    <div className="grid min-w-0 gap-4">
      <SectionHeader title={i18nT('settings.hooks')} />
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        {tab === 'rules' ? (
          <>
            <SegmentedControl
              aria-label={label('scope')}
              options={hookScopes}
              labels={{
                global: label('global'),
                chat: label('chat'),
                project: selectedProject?.name ?? label('project'),
              }}
              menus={{
                project: (
                  <ProjectMenu
                    projects={projects}
                    value={scope === 'project' ? (projectId ?? '') : undefined}
                    allowAll
                    change={(id) => {
                      setScope('project');
                      setSelectedId(id);
                      setSearch('');
                    }}
                  />
                ),
              }}
              value={scope}
              onChange={(next) => {
                setScope(next);
                setSearch('');
              }}
            />
            <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
              <SearchInput
                className="max-w-48"
                aria-label={label('search')}
                placeholder={label('search')}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <IconButton
                aria-label={label('history')}
                title={label('history')}
                onClick={() => setTab('history')}
              >
                <ClockIcon />
              </IconButton>
              {(scope === 'global' || (scope === 'project' && projectId)) && (
                <IconButton
                  aria-label={label(scope === 'global' ? 'user_file' : 'project_file')}
                  title={label(scope === 'global' ? 'user_file' : 'project_file')}
                  disabled={busy}
                  onClick={() => setConfig(scope === 'global' ? null : projectId)}
                >
                  <DocumentTextIcon />
                </IconButton>
              )}
              <IconButton
                aria-label={label('transfer')}
                title={label('transfer')}
                disabled={busy}
                onClick={() => {
                  update.reset();
                  setTransfer(true);
                }}
              >
                <ClipboardDocumentIcon />
              </IconButton>
            </div>
          </>
        ) : (
          <>
            <Button size="sm" variant="ghost" onClick={() => setTab('rules')}>
              <ArrowLeftIcon />
              {label('rules')}
            </Button>
            <div className="flex items-center gap-2">
              <SearchInput
                className="max-w-48"
                aria-label={label('search')}
                placeholder={label('search')}
                value={historySearch}
                onChange={(event) => setHistorySearch(event.target.value)}
              />
              <IconButton
                aria-label={label('refresh')}
                title={label('refresh')}
                disabled={history.isFetching}
                onClick={() => void history.refetch()}
              >
                <ArrowPathIcon />
              </IconButton>
              <IconButton
                aria-label={label('clear')}
                title={label('clear')}
                disabled={busy || !history.data?.pages[0]?.summary.total}
                onClick={() => setRemoving('history')}
              >
                <TrashIcon />
              </IconButton>
            </div>
          </>
        )}
      </div>
      {error && !editing && !removing && !transfer && <ErrorText>{errorMessage(error)}</ErrorText>}
      {tab === 'rules' ? (
        <>
          {visible.length ? (
            <>
              {Array.from(groups, ([id, group]) => (
                <SettingsGroup
                  key={id ?? scope}
                  title={
                    id ? (
                      <span className="break-all" title={projects.get(id)?.path}>
                        {projects.get(id)?.name ?? label('project_missing')} · {group.length}
                      </span>
                    ) : (
                      i18nT('settings.hook_count', { value0: group.length })
                    )
                  }
                  description={id ? undefined : i18nT('settings.hooks_description')}
                >
                  {group.map((rule, index) => {
                    const Icon = actionIcons[rule.action];
                    const project = rule.projectId ? projects.get(rule.projectId) : undefined;
                    const targets = rule.matcher
                      .split('|')
                      .map((target) => target.trim())
                      .filter(Boolean)
                      .join(', ');
                    const summary = [
                      label(rule.event),
                      targets && i18nT('settings.hook_matches', { value0: targets }),
                      rule.condition &&
                        i18nT('settings.hook_input_pattern', { value0: rule.condition }),
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    const edit = () => {
                      update.reset();
                      setEditing(rule);
                    };
                    return (
                      <SettingRow
                        key={rule.id}
                        settingId={'hook-' + rule.id}
                        leading={
                          <span
                            aria-hidden="true"
                            className="grid size-8 shrink-0 place-items-center rounded-chip bg-surface text-ink-2"
                          >
                            <Icon className="size-4" />
                          </span>
                        }
                        title={
                          <button
                            type="button"
                            disabled={busy}
                            onClick={edit}
                            className="flex w-full min-w-0 items-center gap-2 rounded-control text-start focus-visible:shadow-focus"
                          >
                            <span
                              className="truncate font-medium hover:underline"
                              title={rule.name}
                            >
                              {rule.name}
                            </span>
                            <span className="shrink-0 text-ui-subhead text-ink-2">
                              {label(rule.action)}
                            </span>
                          </button>
                        }
                        description={
                          <>
                            <span
                              className="block truncate text-ui-subhead"
                              title={rule.event + ' · ' + summary}
                            >
                              {summary}
                            </span>
                            {rule.directory && (
                              <span
                                className="block truncate text-ui-subhead"
                                title={rule.directory}
                              >
                                {rule.directory}
                              </span>
                            )}
                          </>
                        }
                      >
                        <div className="flex items-center gap-2">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <IconButton
                                disabled={busy}
                                aria-label={i18nT('settings.hook_more', { value0: rule.name })}
                                title={i18nT('settings.hook_more', { value0: rule.name })}
                              >
                                <EllipsisHorizontalIcon />
                              </IconButton>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                              align="end"
                              onCloseAutoFocus={menu.onCloseAutoFocus}
                            >
                              <DropdownMenuItem onSelect={() => menu.defer(edit)}>
                                <PencilSquareIcon />
                                {label('edit')}
                              </DropdownMenuItem>
                              {group.length > 1 && !query && (
                                <>
                                  <DropdownMenuItem
                                    disabled={index === 0}
                                    onSelect={() => move(group, index, -1)}
                                  >
                                    <ArrowUpIcon />
                                    {label('up')}
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    disabled={index === group.length - 1}
                                    onSelect={() => move(group, index, 1)}
                                  >
                                    <ArrowDownIcon />
                                    {label('down')}
                                  </DropdownMenuItem>
                                </>
                              )}
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() => menu.defer(() => setRemoving(rule))}
                              >
                                <TrashIcon />
                                {label('remove')}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                          <Switch
                            label={rule.name}
                            checked={rule.enabled}
                            disabled={busy}
                            onChange={(enabled) => {
                              const next = { ...rule, enabled };
                              if (
                                enabled &&
                                (rule.action === 'command' || (rule.projectId && !project))
                              ) {
                                update.reset();
                                setEditing(next);
                              } else save(next);
                            }}
                          />
                        </div>
                      </SettingRow>
                    );
                  })}
                </SettingsGroup>
              ))}
              <div className="flex justify-end">{add}</div>
            </>
          ) : (
            <EmptyState
              className="rounded-card border border-dashed border-line"
              icon={HookIcon}
              title={label(query ? 'no_match' : 'no_rules')}
              description={query ? undefined : label('empty')}
              action={add}
            />
          )}
        </>
      ) : history.isPending ? (
        <p className="text-ui-body text-ink-2">{label('loading')}</p>
      ) : history.data?.pages[0]?.summary.total === 0 ? (
        <EmptyState icon={ClockIcon} title={label('no_history')} />
      ) : (
        <SettingsGroup>
          {history.error && <ErrorText>{errorMessage(history.error)}</ErrorText>}
          {history.data?.pages
            .flatMap((page) => page.runs)
            .map((run, index) => (
              <div
                key={run.trace?.id ?? `${run.at}-${index}`}
                className="grid min-w-0 gap-1 py-3 text-ui-subhead text-ink-2"
              >
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="truncate text-ui-body text-ink">{run.name}</span>
                  <span>{label('status_' + run.status)}</span>
                </div>
                <span title={run.sessionId}>
                  {[
                    label(run.event),
                    run.target && run.target !== run.event ? run.target : '',
                    run.origin === 'project'
                      ? label('project_file')
                      : run.origin === 'user'
                        ? label('user_file')
                        : '',
                    date.format(run.at),
                    `${run.duration} ms`,
                  ]
                    .filter(Boolean)
                    .join(' \u00b7 ')}
                </span>
                {run.message && <p className="whitespace-pre-wrap break-words">{run.message}</p>}
                {run.trace && (
                  <details>
                    <summary className="cursor-pointer">
                      {[
                        run.trace.format,
                        run.trace.permission?.outcome,
                        run.trace.cause ? run.trace.stage : undefined,
                        ...run.trace.effects,
                        run.exitCode === undefined
                          ? undefined
                          : label('exit_code') + ' ' + run.exitCode,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </summary>
                    <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-ui-caption">
                      {JSON.stringify(
                        {
                          ...run.trace,
                          sessionId: run.sessionId,
                          turnId: run.turnId,
                          toolUseId: run.toolUseId,
                        },
                        null,
                        2,
                      )}
                    </pre>
                  </details>
                )}
              </div>
            ))}
          {history.hasNextPage && (
            <Button
              variant="ghost"
              size="sm"
              disabled={history.isFetching}
              onClick={() => void history.fetchNextPage()}
            >
              {label('older')}
            </Button>
          )}
        </SettingsGroup>
      )}
      {config !== undefined && (
        <HookConfigDialog projectId={config} close={() => setConfig(undefined)} />
      )}
      {transfer && (
        <HookTransfer
          settings={settings.data}
          scope={scope}
          projectId={projectId}
          busy={busy}
          error={update.error}
          close={() => setTransfer(false)}
          importRules={(imported) => persist([...rules, ...imported])}
        />
      )}
      {editing && (
        <HookEditor
          initial={editing}
          projects={projects}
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
                    : persist(rules.filter((rule) => rule.id !== removing.id))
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
