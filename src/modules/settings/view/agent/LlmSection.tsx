import { t as i18nT } from '../../../../core/protocol/i18n';
import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BoltIcon as PlugZap,
  CheckIcon as Check,
  LockClosedIcon as Lock,
  MagnifyingGlassIcon as Search,
  PencilIcon as Pencil,
  PlusIcon as Plus,
  TrashIcon as Trash2,
} from '@heroicons/react/24/outline';
import { StatusPill } from '../../../../ui/StatusPill';
import { ToggleChip } from '../../../../ui/ToggleChip';
import { Switch } from '../../../../ui/Switch';
import { Button } from '../../../../ui/Button';
import { Card } from '../../../../ui/Card';
import { Input } from '../../../../ui/Input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../../ui/Select';
import { cn } from '../../../../ui/cn';
import {
  customApiOptions,
  customApiSchema,
  type CustomApi,
  type LlmCatalogModel,
  type LlmCatalogProvider,
  type LlmModelSettings,
  type LlmProviderView,
  type LlmVerifyInput,
  type LlmVerifyResult,
} from '../../../../core/protocol/llm';
import {
  reasoningEffortLevels,
  llmLimitError,
  llmModelSettings,
  llmModelTimeouts,
  LLM_MODEL_LIMIT,
  LLM_DEFAULT_CONTEXT_WINDOW,
  LLM_DEFAULT_FIRST_EVENT_TIMEOUT_MS,
  LLM_DEFAULT_OUTPUT_TOKENS,
  LLM_DEFAULT_REQUEST_TIMEOUT_MS,
  LLM_DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  type LlmModelTimeouts,
} from '../../../../core/protocol/llm-models';
import { SectionHeader } from '../../../../ui/SectionHeader';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { showToast } from '../../../../ui/Toast';
import { ErrorText } from '../../../../ui/Alert';
import { Spinner } from '../../../../ui/Spinner';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../../../ui/Dialog';
import { Field } from '../../../../ui/Field';
import { llmClient } from '../client';
import { errorMessage } from '../../../../core/protocol/contract';

type Detail = { mode: 'create' } | { mode: 'edit'; id: string };

function ProviderMonogram({ name, size }: { name: string; size: 'sm' | 'md' }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid shrink-0 place-items-center rounded-card bg-fill font-medium text-ink-2',
        size === 'sm' ? 'size-6 text-ui-subhead' : 'size-8 text-ui-body',
      )}
    >
      {(name.trim()[0] ?? i18nT('settings.new')).toUpperCase()}
    </span>
  );
}

const CUSTOM = 'custom';

const compactTokens = (tokens: number) =>
  Intl.NumberFormat('en', { notation: 'compact' }).format(tokens);

const tokenUnits: Record<string, number> = { k: 1_000, m: 1_000_000 };

function parseTokenInput(value: string): number | undefined {
  const text = value.trim().toLowerCase();
  if (!text) return undefined;
  const match = /^(\d+(?:\.\d+)?)([km]?)$/.exec(text);
  if (!match) return Number.NaN;
  const amount = Number(match[1]) * (tokenUnits[match[2] ?? ''] ?? 1);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : Number.NaN;
}

function TokenField({
  label,
  ariaLabel,
  placeholder,
  value,
  onChange,
  quickSelect,
}: {
  label: string;
  ariaLabel: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  quickSelect?: string;
}) {
  const id = useId();
  const active =
    quickSelect !== undefined && parseTokenInput(value) === parseTokenInput(quickSelect);
  return (
    <div className="grid gap-2 text-ui-body">
      <label htmlFor={id}>{label}</label>
      <div className="flex items-center gap-2">
        <Input
          aria-label={ariaLabel}
          autoComplete="off"
          id={id}
          inputMode="text"
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        {quickSelect !== undefined && (
          <ToggleChip
            className="inline-flex h-[calc(var(--spacing-control-sm)+2px)] shrink-0 items-center touch:h-[calc(var(--spacing-control-lg)+2px)]"
            pressed={active}
            onClick={() => onChange(active ? '' : quickSelect)}
          >
            {quickSelect}
          </ToggleChip>
        )}
      </div>
    </div>
  );
}

type TimeoutInputs = { firstEvent: string; idle: string; request: string };

function parseTimeoutInput(value: string): number | undefined {
  const text = value.trim();
  if (!text) return undefined;
  if (!/^\d+$/.test(text)) return Number.NaN;
  const ms = Number(text) * 1000;
  return Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : Number.NaN;
}

function timeoutInputs(settings: LlmModelSettings): TimeoutInputs {
  const seconds = (ms: number | undefined) => (ms ? String(ms / 1000) : '');
  return {
    firstEvent: seconds(settings.firstEventTimeoutMs),
    idle: seconds(settings.streamIdleTimeoutMs),
    request: seconds(settings.requestTimeoutMs),
  };
}

function timeoutSettings(inputs: TimeoutInputs): LlmModelTimeouts | null {
  const firstEvent = parseTimeoutInput(inputs.firstEvent);
  const idle = parseTimeoutInput(inputs.idle);
  const request = parseTimeoutInput(inputs.request);
  if ([firstEvent, idle, request].some((value) => Number.isNaN(value))) return null;
  return llmModelTimeouts({
    ...(firstEvent && { firstEventTimeoutMs: firstEvent }),
    ...(idle && { streamIdleTimeoutMs: idle }),
    ...(request && { requestTimeoutMs: request }),
  });
}

function TimeoutField({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="grid gap-2 text-ui-body">
      <label htmlFor={id}>{label}</label>
      <Input
        aria-label={label}
        autoComplete="off"
        id={id}
        inputMode="numeric"
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function TimeoutFields({
  value,
  onChange,
}: {
  value: TimeoutInputs;
  onChange: (value: TimeoutInputs) => void;
}) {
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 text-ui-body">{i18nT('settings.request_time_limits')}</legend>
      <div className="grid gap-3">
        <TimeoutField
          label={i18nT('settings.first_event_timeout')}
          placeholder={i18nT('settings.default_2', {
            value0: LLM_DEFAULT_FIRST_EVENT_TIMEOUT_MS / 1000,
          })}
          value={value.firstEvent}
          onChange={(firstEvent) => onChange({ ...value, firstEvent })}
        />
        <TimeoutField
          label={i18nT('settings.stream_idle_timeout')}
          placeholder={i18nT('settings.default_2', {
            value0: LLM_DEFAULT_STREAM_IDLE_TIMEOUT_MS / 1000,
          })}
          value={value.idle}
          onChange={(idle) => onChange({ ...value, idle })}
        />
        <TimeoutField
          label={i18nT('settings.request_timeout')}
          placeholder={i18nT('settings.default_2', {
            value0: LLM_DEFAULT_REQUEST_TIMEOUT_MS / 1000,
          })}
          value={value.request}
          onChange={(request) => onChange({ ...value, request })}
        />
      </div>
    </fieldset>
  );
}

function defaultDetail(providers: LlmProviderView[]): Detail | null {
  const provider = providers.find(({ enabled }) => enabled) ?? providers[0];
  return provider ? { mode: 'edit', id: provider.id } : null;
}

interface ModelDialogProps {
  model: string;
  settings: LlmModelSettings;
  onClose: () => void;
  onSave: (settings: LlmModelSettings) => void;
}

function ModelSettingsDialog({
  catalogModel,
  ...props
}: ModelDialogProps & { catalogModel: LlmCatalogModel | undefined }) {
  return catalogModel ? (
    <CatalogModelDialog
      model={catalogModel}
      settings={props.settings}
      onClose={props.onClose}
      onSave={props.onSave}
    />
  ) : (
    <CustomModelDialog {...props} />
  );
}

function CustomModelDialog({ model, settings, onClose, onSave }: ModelDialogProps) {
  const [contextWindow, setContextWindow] = useState(settings.contextWindow?.toString() ?? '');
  const [maxOutputTokens, setMaxOutputTokens] = useState(
    settings.maxOutputTokens?.toString() ?? '',
  );
  const [effortLevels, setEffortLevels] = useState(settings.effortLevels ?? []);
  const [effort, setEffort] = useState(settings.effort ?? settings.effortLevels?.[0] ?? '');
  const [vision, setVision] = useState(settings.vision ?? false);
  const [timeoutInput, setTimeoutInput] = useState(() => timeoutInputs(settings));
  const [error, setError] = useState<string | null>(null);
  const levels = reasoningEffortLevels.filter((level) => effortLevels.includes(level));
  const currentEffort = levels.includes(effort as (typeof levels)[number]) ? effort : levels[0];
  const save = () => {
    const context = parseTokenInput(contextWindow);
    const output = parseTokenInput(maxOutputTokens);
    if (Number.isNaN(context) || Number.isNaN(output)) {
      setError(i18nT('settings.the_number_of_token'));
      return;
    }
    const limitError = llmLimitError(
      { contextWindow: context, maxOutputTokens: output },
      { contextWindow: LLM_DEFAULT_CONTEXT_WINDOW, maxOutputTokens: LLM_DEFAULT_OUTPUT_TOKENS },
    );
    if (limitError) {
      setError(limitError);
      return;
    }
    const timeouts = timeoutSettings(timeoutInput);
    if (!timeouts) {
      setError(i18nT('settings.the_time_limit_must_be'));
      return;
    }
    onSave({
      ...(context ? { contextWindow: context } : {}),
      ...(output ? { maxOutputTokens: output } : {}),
      ...(vision ? { vision: true } : {}),
      ...timeouts,
      effortLevels: levels,
      ...(levels.length
        ? { effort: levels.includes(effort as (typeof levels)[number]) ? effort : levels[0] }
        : {}),
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{i18nT('settings.edit_model_settings')}</DialogTitle>
          <DialogClose aria-label={i18nT('settings.close_model_settings')} />
        </DialogHeader>
        <DialogDescription>{i18nT('settings.the_default_value_is')}</DialogDescription>
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Field label={i18nT('settings.model_id')}>
            <Input readOnly value={model} />
          </Field>
          <TokenField
            ariaLabel={i18nT('settings.context_window')}
            label={i18nT('settings.context_window_tokens')}
            placeholder={i18nT('settings.default_2', { value0: LLM_DEFAULT_CONTEXT_WINDOW })}
            quickSelect="1M"
            value={contextWindow}
            onChange={setContextWindow}
          />
          <TokenField
            ariaLabel={i18nT('settings.maximum_output_2')}
            label={i18nT('settings.maximum_output_tokens')}
            placeholder={i18nT('settings.default_2', { value0: LLM_DEFAULT_OUTPUT_TOKENS })}
            value={maxOutputTokens}
            onChange={setMaxOutputTokens}
          />
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-ui-body">{i18nT('settings.input_type')}</legend>
            <div className="flex flex-wrap gap-1.5">
              <span
                className="flex items-center gap-1 rounded-control border border-transparent bg-selected px-2 py-1 text-ui-subhead text-ink"
                title={i18nT('settings.text_input_is_permanently')}
              >
                {i18nT('settings.text')}

                <Lock aria-hidden="true" className="size-4" />
              </span>
              <ToggleChip pressed={vision} onClick={() => setVision((current) => !current)}>
                {i18nT('settings.vision_2')}
              </ToggleChip>
            </div>
          </fieldset>
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-ui-body">
              {i18nT('settings.think_about_intensity_levels')}
            </legend>
            <div className="flex flex-wrap gap-1.5">
              {reasoningEffortLevels.map((level) => (
                <ToggleChip
                  key={level}
                  pressed={effortLevels.includes(level)}
                  onClick={() =>
                    setEffortLevels((current) =>
                      current.includes(level)
                        ? current.filter((item) => item !== level)
                        : [...current, level],
                    )
                  }
                >
                  {level}
                </ToggleChip>
              ))}
            </div>
          </fieldset>
          {levels.length > 0 && (
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-ui-body">
                {i18nT('settings.default_thinking_intensity')}
              </legend>
              <div className="flex flex-wrap gap-1.5">
                {levels.map((level) => (
                  <ToggleChip
                    key={level}
                    pressed={currentEffort === level}
                    onClick={() => setEffort(level)}
                  >
                    {level}
                  </ToggleChip>
                ))}
              </div>
            </fieldset>
          )}
          <TimeoutFields value={timeoutInput} onChange={setTimeoutInput} />
          {error && <ErrorText>{error}</ErrorText>}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose} variant="ghost">
              {i18nT('settings.cancel')}
            </Button>
            <Button type="submit">{i18nT('settings.application')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CatalogModelDialog({
  model,
  settings,
  onClose,
  onSave,
}: {
  model: LlmCatalogModel;
  settings: LlmModelSettings;
  onClose: () => void;
  onSave: (settings: LlmModelSettings) => void;
}) {
  const levels = model.effortLevels;
  const [effort, setEffort] = useState(
    settings.effort && levels.includes(settings.effort) ? settings.effort : (levels[0] ?? ''),
  );
  const [contextWindow, setContextWindow] = useState(settings.contextWindow?.toString() ?? '');
  const [maxOutputTokens, setMaxOutputTokens] = useState(
    settings.maxOutputTokens?.toString() ?? '',
  );
  const [timeoutInput, setTimeoutInput] = useState(() => timeoutInputs(settings));
  const [error, setError] = useState<string | null>(null);
  const context = parseTokenInput(contextWindow);
  const output = parseTokenInput(maxOutputTokens);
  const overCatalog = (context ?? 0) > model.contextWindow || (output ?? 0) > model.maxOutputTokens;
  const save = () => {
    if (Number.isNaN(context) || Number.isNaN(output)) {
      setError(i18nT('settings.the_number_of_token'));
      return;
    }
    const limitError = llmLimitError({ contextWindow: context, maxOutputTokens: output }, model);
    if (limitError) {
      setError(limitError);
      return;
    }
    const timeouts = timeoutSettings(timeoutInput);
    if (!timeouts) {
      setError(i18nT('settings.the_time_limit_must_be'));
      return;
    }
    onSave({
      ...(context ? { contextWindow: context } : {}),
      ...(output ? { maxOutputTokens: output } : {}),
      ...timeouts,
      effortLevels: levels,
      ...(effort ? { effort } : {}),
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{model.name}</DialogTitle>
          <DialogClose aria-label={i18nT('settings.close_model_settings')} />
        </DialogHeader>
        <DialogDescription>
          {i18nT('settings.context')}
          {compactTokens(model.contextWindow)} {i18nT('settings.maximum_output')}{' '}
          {compactTokens(model.maxOutputTokens)}
          {model.vision ? i18nT('settings.support_images') : ''}。
        </DialogDescription>
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <TokenField
            ariaLabel={i18nT('settings.context_window')}
            label={i18nT('settings.context_window_tokens')}
            placeholder={i18nT('settings.directory', { value0: model.contextWindow })}
            quickSelect="1M"
            value={contextWindow}
            onChange={setContextWindow}
          />
          <TokenField
            ariaLabel={i18nT('settings.maximum_output_2')}
            label={i18nT('settings.maximum_output_tokens')}
            placeholder={i18nT('settings.directory', { value0: model.maxOutputTokens })}
            value={maxOutputTokens}
            onChange={setMaxOutputTokens}
          />
          {overCatalog && (
            <p className="text-ui-subhead text-warning">
              {i18nT('settings.exceeding_the_manufacturer_s')}
            </p>
          )}
          {levels.length > 0 ? (
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-ui-body">
                {i18nT('settings.default_thinking_intensity')}
              </legend>
              <div className="flex flex-wrap gap-1.5">
                {levels.map((level) => (
                  <ToggleChip
                    key={level}
                    pressed={effort === level}
                    onClick={() => setEffort(level)}
                  >
                    {level}
                  </ToggleChip>
                ))}
              </div>
            </fieldset>
          ) : (
            <p className="text-ui-body text-ink-2">{i18nT('settings.this_model_does_not')}</p>
          )}
          <TimeoutFields value={timeoutInput} onChange={setTimeoutInput} />
          {error && <ErrorText>{error}</ErrorText>}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose} variant="ghost">
              {i18nT('settings.cancel')}
            </Button>
            <Button type="submit">{i18nT('settings.application')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function LlmSection() {
  const queryClient = useQueryClient();
  const providerList = useQuery({
    queryKey: ['llm', 'providers'],
    queryFn: () => llmClient.list(),
    enabled: Boolean(window.nisyro),
  });
  const catalogList = useQuery({
    queryKey: ['llm', 'catalog'],
    queryFn: () => llmClient.catalog(),
    enabled: Boolean(window.nisyro),
  });
  const providers = providerList.data;
  const catalog = catalogList.data ?? [];
  const loadError = providerList.error ?? catalogList.error;
  const [selection, setSelection] = useState<Detail | null>(null);
  const [busy, setBusy] = useState(false);

  const detail =
    selection && (selection.mode === 'create' || providers?.some(({ id }) => id === selection.id))
      ? selection
      : defaultDetail(providers ?? []);

  const run = async (operation: () => Promise<void>) => {
    if (!window.nisyro) return;
    setBusy(true);
    setSelection(detail);
    try {
      await operation();
      void queryClient.invalidateQueries({ queryKey: ['llm', 'providers'] });
    } catch (cause) {
      showToast({
        variant: 'error',
        title: i18nT('settings.supplier_operation_failed'),
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  if (!window.nisyro) {
    return (
      <div className="grid gap-10" data-setting-id="providers">
        <SectionHeader title={i18nT('settings.model_service')} />
        <p className="text-ui-body text-ink-2">
          {i18nT('settings.model_serving_configuration_is')}
        </p>
      </div>
    );
  }

  const selected =
    detail?.mode === 'edit' ? ((providers ?? []).find(({ id }) => id === detail.id) ?? null) : null;
  const detailProvider = detail?.mode === 'create' ? null : selected;
  const detailOpen = detail?.mode === 'create' || selected !== null;
  const groups = [
    {
      label: i18nT('settings.built_in_manufacturer'),
      items: (providers ?? []).filter(({ piProvider }) => piProvider),
    },
    {
      label: i18nT('settings.customize'),
      items: (providers ?? []).filter(({ piProvider }) => !piProvider),
    },
  ];

  const handleSaved = (saved: LlmProviderView, source: Detail | null) => {
    queryClient.setQueryData<LlmProviderView[]>(['llm', 'providers'], (current) =>
      current?.some(({ id }) => id === saved.id)
        ? current.map((item) => (item.id === saved.id ? saved : item))
        : [...(current ?? []), saved],
    );
    setSelection((current) => (current === source ? { mode: 'edit', id: saved.id } : current));
    void queryClient.invalidateQueries({ queryKey: ['llm', 'providers'] });
  };

  return (
    <div className="@container grid gap-10" data-setting-id="providers">
      <SectionHeader
        action={
          <Button onClick={() => setSelection({ mode: 'create' })} size="sm">
            <Plus />
            {i18nT('settings.add_provider')}
          </Button>
        }
        title={i18nT('settings.model_service')}
      />
      <div className="grid gap-4 @2xl:grid-cols-[15rem_minmax(0,1fr)] @2xl:gap-6">
        <div className="grid content-start gap-1">
          {groups.map(({ label, items }) =>
            items.length ? (
              <div className="grid" key={label}>
                <p className="px-2 pb-1 pt-3 text-ui-subhead text-ink-2">{label}</p>
                <ul className="grid gap-0.5">
                  {items.map((provider) => {
                    const active = detail?.mode === 'edit' && detail.id === provider.id;
                    return (
                      <li key={provider.id}>
                        <button
                          aria-current={active ? 'true' : undefined}
                          className={cn(
                            'flex h-8 w-full min-w-0 items-center gap-2.5 rounded-card px-2 text-left text-ui-body transition-colors',
                            active
                              ? 'bg-hover text-ink'
                              : 'text-ink-2 hover:bg-hover hover:text-ink',
                          )}
                          onClick={() => setSelection({ mode: 'edit', id: provider.id })}
                          type="button"
                        >
                          <ProviderMonogram name={provider.name} size="sm" />
                          <span className="truncate">{provider.name}</span>
                          <span
                            aria-hidden="true"
                            className={cn(
                              'ms-auto size-1.5 shrink-0 rounded-full',
                              provider.enabled ? 'bg-success' : 'bg-line-strong',
                            )}
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null,
          )}
        </div>
        {detailOpen ? (
          <SettingsGroup>
            <div className="py-4">
              <ProviderDetail
                busy={busy}
                catalog={catalog}
                key={detailProvider?.id ?? 'create'}
                onCancelCreate={() => setSelection(null)}
                onRemove={(id) => void run(() => llmClient.remove(id))}
                onSaved={(saved) => handleSaved(saved, selection)}
                onSetEnabled={(id, enabled) =>
                  void run(() => llmClient.setEnabled({ id, enabled }))
                }
                provider={detailProvider}
              />
            </div>
          </SettingsGroup>
        ) : providers?.length === 0 ? (
          <SettingsGroup>
            <p className="py-3.5 text-ui-body text-ink-2">
              {i18nT('settings.there_is_no_configuration')}
            </p>
          </SettingsGroup>
        ) : null}
      </div>
      {loadError && <ErrorText>{errorMessage(loadError)}</ErrorText>}
    </div>
  );
}

function ProviderDetail({
  busy,
  catalog,
  onCancelCreate,
  onRemove,
  onSaved,
  onSetEnabled,
  provider,
}: {
  busy: boolean;
  catalog: LlmCatalogProvider[];
  onCancelCreate: () => void;
  onRemove: (id: string) => void;
  onSaved: (provider: LlmProviderView) => void;
  onSetEnabled: (id: string, enabled: boolean) => void;
  provider: LlmProviderView | null;
}) {
  const creating = provider === null;
  const [piProvider, setPiProvider] = useState<string | null>(provider?.piProvider ?? null);
  const vendor = catalog.find(({ id }) => id === piProvider);
  const [name, setName] = useState(provider?.name ?? '');
  const [api, setApi] = useState<CustomApi>(provider?.api ?? 'openai-completions');
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [models, setModels] = useState<string[]>(provider ? [...provider.models] : []);
  const [modelInput, setModelInput] = useState('');
  const [modelConfigs, setModelConfigs] = useState<Record<string, LlmModelSettings>>(() =>
    provider
      ? Object.fromEntries(provider.models.map((id) => [id, llmModelSettings(provider, id)]))
      : {},
  );
  const [addingModel, setAddingModel] = useState(false);
  const [editingModel, setEditingModel] = useState<string | null>(null);
  const [modelChecks, setModelChecks] = useState<
    Record<
      string,
      {
        baseUrl: string;
        apiKey: string;
        settings: LlmModelSettings | undefined;
        result: LlmVerifyResult | null;
      }
    >
  >({});
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const verifyConnection = useMutation({
    mutationFn: (input: LlmVerifyInput) =>
      llmClient
        .verify(input)
        .catch((cause: unknown): LlmVerifyResult => ({ ok: false, message: errorMessage(cause) })),
  });
  const verifying = verifyConnection.isPending;
  const verifyResult = verifyConnection.data ?? null;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = { api, name, baseUrl, apiKey, models, modelConfigs };

  const invalidateDetection = () => {
    verifyConnection.reset();
    setModelChecks({});
    setImportNotice(null);
  };

  const chooseVendor = (id: string) => {
    const next = catalog.find((item) => item.id === id);
    setPiProvider(next?.id ?? null);
    setName(next?.name ?? '');
    setBaseUrl('');
    setModels(next?.models[0] ? [next.models[0].id] : []);
    setModelConfigs({});
    invalidateDetection();
  };

  const payload = (next: typeof form) => ({
    id: provider?.id,
    name: next.name,
    ...(piProvider ? {} : { api: next.api, baseUrl: next.baseUrl }),
    apiKey: next.apiKey || undefined,
    models: next.models,
    modelConfigs: Object.fromEntries(
      next.models.map((id) => [id, next.modelConfigs[id] ?? { effortLevels: [] }]),
    ),
    piProvider,
  });

  const addModel = (id: string) => {
    const value = id.trim();
    if (!value || models.includes(value)) return;
    if (value.length > 200) {
      setImportNotice(i18nT('settings.model_id_cannot_exceed'));
      return;
    }
    if (models.length >= LLM_MODEL_LIMIT) {
      setImportNotice(i18nT('settings.the_number_of_models'));
      return;
    }
    const nextModels = [...models, value];
    setModels(nextModels);
    setModelInput('');
    setImportNotice(null);
    void persist({ models: nextModels });
  };

  const removeModel = (value: string) => {
    if (models.length <= 1) {
      setImportNotice(i18nT('settings.keep_at_least_one'));
      return;
    }
    const nextConfigs = { ...modelConfigs };
    delete nextConfigs[value];
    setModelConfigs(nextConfigs);
    setModelChecks((current) => {
      const rest = { ...current };
      delete rest[value];
      return rest;
    });
    const nextModels = models.filter((item) => item !== value);
    setModels(nextModels);
    void persist({ models: nextModels, modelConfigs: nextConfigs });
  };

  const importModels = (list: string[]) => {
    const merged = [...new Set([...models, ...list])];
    const imported = merged.slice(0, LLM_MODEL_LIMIT);
    setModels(imported);
    setImportNotice(
      merged.length > LLM_MODEL_LIMIT
        ? i18nT('settings.there_are_too_many', { value0: merged.length - LLM_MODEL_LIMIT })
        : i18nT('settings.models_imported', {
            value0: imported.length - models.length,
          }),
    );
    void persist({ models: imported });
  };

  const adoptApiBase = (discovered: string) => {
    setBaseUrl(discovered);
    void persist({ baseUrl: discovered });
  };

  const verify = () => {
    if (!window.nisyro || verifying) return;
    verifyConnection.mutate(
      { id: provider?.id, api, baseUrl, apiKey: apiKey || undefined },
      { onSuccess: (result) => result.baseUrl && adoptApiBase(result.baseUrl) },
    );
  };

  const verifyModel = async (id: string) => {
    if (!window.nisyro || modelChecks[id]?.result === null) return;
    const inputs = { baseUrl, apiKey, settings: modelConfigs[id] };
    setModelChecks((current) => ({ ...current, [id]: { ...inputs, result: null } }));
    const request = {
      id: provider?.id,
      piProvider,
      api: piProvider ? undefined : api,
      baseUrl: piProvider ? undefined : baseUrl,
      apiKey: apiKey || undefined,
      model: id,
      settings: inputs.settings,
    };
    let result: LlmVerifyResult;
    try {
      result = await llmClient.verifyModel(request);
    } catch (cause) {
      result = { ok: false, message: errorMessage(cause) };
    }
    setModelChecks((current) => {
      const check = current[id];
      const stillPending =
        check?.result === null &&
        check.baseUrl === inputs.baseUrl &&
        check.apiKey === inputs.apiKey &&
        check.settings === inputs.settings;
      return stillPending ? { ...current, [id]: { ...check, result } } : current;
    });
    if (result.baseUrl) adoptApiBase(result.baseUrl);
  };

  const persist = async (next: Partial<typeof form> = {}) => {
    if (creating || !window.nisyro) return;
    const d = { ...form, ...next };
    if (!d.name.trim()) {
      setError(i18nT('settings.name_cannot_be_empty'));
      return;
    }
    if (!piProvider && !URL.canParse(d.baseUrl)) {
      setError(i18nT('settings.api_address_format_is'));
      return;
    }
    setError(null);
    try {
      const saved = await llmClient.save(payload(d));
      if (d.apiKey) setApiKey((current) => (current === d.apiKey ? '' : current));
      onSaved(saved);
    } catch (cause) {
      showToast({
        variant: 'error',
        title: i18nT('settings.save_failed'),
        description: errorMessage(cause),
      });
    }
  };

  const persistIfChanged = () => {
    if (creating) return;
    if (name !== provider.name || baseUrl.replace(/\/+$/, '') !== provider.baseUrl || apiKey !== '')
      void persist();
  };

  const save = async () => {
    if (!window.nisyro || saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await llmClient.save(payload(form));
      onSaved(saved);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSaving(false);
  };

  return (
    <div className="grid content-start gap-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <ProviderMonogram name={provider?.name ?? name} size="md" />
          <strong className="truncate text-ui-title-3">
            {provider?.name ?? i18nT('settings.create_new_provider')}
          </strong>
        </div>
        {provider && (
          <div className="flex shrink-0 items-center gap-2">
            <Switch
              checked={provider.enabled}
              disabled={busy}
              label={
                provider.enabled
                  ? i18nT('settings.disable', { value0: provider.name })
                  : i18nT('settings.enable', { value0: provider.name })
              }
              onChange={(enabled) => onSetEnabled(provider.id, enabled)}
            />
            {confirmDelete ? (
              <>
                <Button
                  disabled={busy}
                  onClick={() => onRemove(provider.id)}
                  size="sm"
                  variant="destructive"
                >
                  {i18nT('settings.confirm_deletion')}
                </Button>
                <Button
                  aria-label={i18nT('settings.undelete')}
                  onClick={() => setConfirmDelete(false)}
                  size="sm"
                  variant="ghost"
                >
                  {i18nT('settings.cancel')}
                </Button>
              </>
            ) : (
              <Button
                aria-label={i18nT('settings.delete', { value0: provider.name })}
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
                size="icon-sm"
                variant="ghost"
              >
                <Trash2 />
              </Button>
            )}
          </div>
        )}
      </div>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (creating) void save();
          else void persist();
        }}
      >
        {creating ? (
          <div className="grid gap-2 text-ui-body">
            {i18nT('settings.manufacturer')}

            <Select onValueChange={chooseVendor} value={piProvider ?? CUSTOM}>
              <SelectTrigger
                aria-label={i18nT('settings.manufacturer')}
                className="w-full text-ui-body"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={CUSTOM}>{i18nT('settings.customize')}</SelectItem>
                {catalog.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : piProvider ? (
          <p className="text-ui-subhead text-ink-2 wrap-anywhere">
            {vendor?.name ?? piProvider} · {provider.baseUrl}
          </p>
        ) : null}
        <Field label={i18nT('settings.name')}>
          <Input
            autoComplete="off"
            onBlur={() => persistIfChanged()}
            onChange={(event) => {
              setName(event.target.value);
            }}
            required
            value={name}
          />
        </Field>
        {!piProvider && (
          <>
            <div className="grid gap-2 text-ui-body">
              {i18nT('settings.api_protocol')}

              <Select
                value={api}
                disabled={
                  verifying || Object.values(modelChecks).some((check) => check.result === null)
                }
                onValueChange={(value) => {
                  const next = customApiSchema.parse(value);
                  setApi(next);
                  invalidateDetection();
                  void persist({ api: next });
                }}
              >
                <SelectTrigger
                  aria-label={i18nT('settings.api_protocol')}
                  className="w-full text-ui-body"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {customApiSchema.options.map((value) => (
                    <SelectItem key={value} value={value}>
                      {customApiOptions[value].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Field label={i18nT('settings.api_address')}>
              <Input
                autoComplete="off"
                onBlur={() => persistIfChanged()}
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                  invalidateDetection();
                }}
                placeholder={customApiOptions[api].placeholder}
                required
                type="url"
                value={baseUrl}
              />
            </Field>
          </>
        )}
        <div className="grid gap-2 text-ui-body">
          <span>API Key</span>
          <Input
            autoComplete="off"
            onBlur={() => persistIfChanged()}
            onChange={(event) => {
              setApiKey(event.target.value);
              invalidateDetection();
            }}
            placeholder={creating ? 'sk-…' : i18nT('settings.saved_leave_blank_to')}
            required={creating}
            type="password"
            value={apiKey}
          />
          <p className="text-ui-subhead text-ink-2">{i18nT('settings.the_key_is_encrypted')}</p>
        </div>
        <div className="grid gap-2 text-ui-body">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="whitespace-nowrap">
              {i18nT('settings.model_list')}{' '}
              <span className="text-ui-subhead text-ink-2">
                {models.length} / {LLM_MODEL_LIMIT}
              </span>
            </span>
            <div className="flex items-center gap-2">
              {!piProvider && (
                <Button
                  disabled={verifying || !baseUrl}
                  onClick={verify}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  {verifying ? <Spinner /> : null}
                  {verifying
                    ? i18nT('settings.under_detection')
                    : i18nT('settings.detection_model')}
                </Button>
              )}
              <Button
                disabled={piProvider !== null && !vendor}
                onClick={() => {
                  setAddingModel(true);
                  if (!piProvider && !verifyResult && !verifying) verify();
                }}
                size="sm"
                variant="secondary"
              >
                <Plus />
                {i18nT('settings.add_model')}
              </Button>
            </div>
          </div>
          {verifyResult && (
            <p
              className={cn(
                'flex flex-wrap items-center gap-1.5 text-ui-subhead wrap-anywhere',
                verifyResult.ok ? 'text-success' : 'text-danger',
              )}
              role="status"
            >
              {verifyResult.ok && <Check className="size-4 shrink-0" />}
              {verifyResult.message}
              {verifyResult.ok && verifyResult.models?.length ? (
                <button
                  className="underline underline-offset-2"
                  onClick={() => importModels(verifyResult.models!)}
                  type="button"
                >
                  {i18nT('settings.one_click_import')}
                </button>
              ) : null}
            </p>
          )}
          <ul className="divide-y">
            {models.map((id) => {
              const catalogModel = vendor?.models.find((model) => model.id === id);
              const settings = catalogModel
                ? {
                    ...modelConfigs[id],
                    vision: catalogModel.vision,
                    contextWindow: modelConfigs[id]?.contextWindow ?? catalogModel.contextWindow,
                  }
                : modelConfigs[id];
              const check = modelChecks[id];
              const result = check ? (check.result ?? 'pending') : undefined;
              return (
                <li className="grid gap-1 px-3 py-2" key={id}>
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-ui-subhead"
                      title={catalogModel?.name ?? id}
                    >
                      {id}
                    </span>
                    {vendor && !catalogModel && (
                      <StatusPill dot={false} size="sm">
                        {i18nT('settings.removed')}
                      </StatusPill>
                    )}
                    {settings?.vision && (
                      <StatusPill dot={false} size="sm">
                        {i18nT('settings.vision_2')}
                      </StatusPill>
                    )}
                    {settings?.contextWindow && (
                      <StatusPill dot={false} size="sm">
                        {compactTokens(settings.contextWindow)}
                      </StatusPill>
                    )}
                    <div className="flex shrink-0 items-center">
                      <Button
                        aria-label={i18nT('settings.detection_model_2', { value0: id })}
                        disabled={(!piProvider && !baseUrl) || result === 'pending'}
                        onClick={() => void verifyModel(id)}
                        size="icon-xs"
                        title={i18nT('settings.check_availability')}
                        variant="ghost"
                      >
                        {result === 'pending' ? <Spinner size="sm" /> : <PlugZap />}
                      </Button>
                      <Button
                        aria-label={i18nT('settings.edit_model_2', { value0: id })}
                        disabled={piProvider !== null && !catalogModel}
                        onClick={() => setEditingModel(id)}
                        size="icon-xs"
                        title={i18nT('settings.edit_model')}
                        variant="ghost"
                      >
                        <Pencil />
                      </Button>
                      <Button
                        aria-label={i18nT('settings.remove_model_2', { value0: id })}
                        onClick={() => removeModel(id)}
                        size="icon-xs"
                        title={i18nT('settings.remove_model')}
                        variant="ghost"
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </div>
                  {settings?.effortLevels?.length ? (
                    <span className="text-ui-subhead text-ink-2">
                      {i18nT('settings.think')}
                      {settings.effortLevels.join(' · ')}
                      {catalogModel && settings.effort
                        ? i18nT('settings.default_3', { value0: settings.effort })
                        : ''}
                    </span>
                  ) : null}
                  {result && result !== 'pending' && (
                    <p
                      className={cn(
                        'text-ui-subhead wrap-anywhere',
                        result.ok ? 'text-success' : 'text-danger',
                      )}
                      role="status"
                    >
                      {result.message}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          {importNotice && (
            <p className="text-ui-subhead text-ink-2" role="status">
              {importNotice}
            </p>
          )}
          <p className="text-ui-subhead text-ink-2">
            {piProvider
              ? i18nT('settings.the_model_catalog_is')
              : i18nT('settings.the_list_result_does')}
          </p>
        </div>
        {error && <ErrorText>{error}</ErrorText>}
        {creating && (
          <div className="flex items-center justify-end gap-2">
            <Button onClick={onCancelCreate} variant="ghost">
              {i18nT('settings.cancel')}
            </Button>
            <Button disabled={saving || !models.length} type="submit">
              {saving ? i18nT('settings.processing') : i18nT('settings.save')}
            </Button>
          </div>
        )}
      </form>
      {addingModel && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setAddingModel(false);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{i18nT('settings.add_model')}</DialogTitle>
              <DialogClose aria-label={i18nT('settings.close_add_model')} />
            </DialogHeader>
            <DialogDescription>
              {vendor
                ? i18nT('settings.select_from_the_model', {
                    value0: vendor.name,
                  })
                : i18nT('settings.first_detect_the_model')}
            </DialogDescription>
            {vendor ? (
              <div className="mt-4 grid gap-3">
                <Input
                  aria-label={i18nT('settings.search_model')}
                  value={modelInput}
                  onChange={(event) => setModelInput(event.target.value)}
                  placeholder={i18nT('settings.search_for_models')}
                />
                <Card
                  asChild
                  className="max-h-72 divide-y overflow-y-auto in-data-wallpaper:wallpaper-panel"
                >
                  <ul>
                    {vendor.models
                      .filter((model) =>
                        `${model.id} ${model.name}`
                          .toLowerCase()
                          .includes(modelInput.trim().toLowerCase()),
                      )
                      .map((model) => (
                        <li className="flex min-w-0 items-center gap-2 px-3 py-2" key={model.id}>
                          <span className="grid min-w-0 flex-1">
                            <span className="truncate text-ui-body">{model.name}</span>
                            <span className="truncate font-mono text-ui-subhead text-ink-2">
                              {model.id} · {compactTokens(model.contextWindow)}
                              {model.vision ? i18nT('settings.vision') : ''}
                            </span>
                          </span>
                          <Button
                            aria-label={i18nT('settings.add_model_2', {
                              value0: model.id,
                            })}
                            disabled={models.includes(model.id) || models.length >= LLM_MODEL_LIMIT}
                            onClick={() => addModel(model.id)}
                            size="icon-xs"
                            variant="ghost"
                          >
                            {models.includes(model.id) ? <Check /> : <Plus />}
                          </Button>
                        </li>
                      ))}
                  </ul>
                </Card>
                {importNotice && (
                  <p className="text-ui-subhead text-ink-2" role="status">
                    {importNotice}
                  </p>
                )}
              </div>
            ) : (
              <div className="mt-4 grid gap-3">
                <Button
                  disabled={verifying || !baseUrl}
                  onClick={verify}
                  size="sm"
                  variant="secondary"
                >
                  {verifying ? <Spinner /> : <Search />}{' '}
                  {verifying
                    ? i18nT('settings.under_detection')
                    : i18nT('settings.detection_model')}
                </Button>
                <Input
                  aria-label={i18nT('settings.search_or_enter_model')}
                  value={modelInput}
                  onChange={(event) => setModelInput(event.target.value)}
                  placeholder={i18nT('settings.search_or_enter_model_2')}
                />
                <Card
                  asChild
                  className="max-h-60 divide-y overflow-y-auto in-data-wallpaper:wallpaper-panel"
                >
                  <ul>
                    {(verifyResult?.models ?? [])
                      .filter((id) => id.toLowerCase().includes(modelInput.trim().toLowerCase()))
                      .map((id) => (
                        <li className="flex min-w-0 items-center gap-2 px-3 py-2" key={id}>
                          <span
                            className="min-w-0 flex-1 truncate font-mono text-ui-subhead"
                            title={id}
                          >
                            {id}
                          </span>
                          <Button
                            aria-label={i18nT('settings.add_model_2', { value0: id })}
                            disabled={models.includes(id) || models.length >= LLM_MODEL_LIMIT}
                            onClick={() => addModel(id)}
                            size="icon-xs"
                            variant="ghost"
                          >
                            {models.includes(id) ? <Check /> : <Plus />}
                          </Button>
                        </li>
                      ))}
                  </ul>
                </Card>
                {verifyResult && (
                  <p
                    className={cn(
                      'text-ui-subhead',
                      verifyResult.ok ? 'text-success' : 'text-danger',
                    )}
                    role="status"
                  >
                    {verifyResult.message}
                  </p>
                )}
                {importNotice && (
                  <p className="text-ui-subhead text-ink-2" role="status">
                    {importNotice}
                  </p>
                )}
                <div className="flex items-center justify-end gap-2">
                  {verifyResult?.models?.length ? (
                    <Button
                      onClick={() => importModels(verifyResult.models!)}
                      size="sm"
                      variant="secondary"
                    >
                      {i18nT('settings.one_click_import')}
                    </Button>
                  ) : null}
                  <Button
                    disabled={!modelInput.trim() || models.includes(modelInput.trim())}
                    onClick={() => addModel(modelInput)}
                    size="sm"
                  >
                    {i18nT('settings.add_this_id')}
                  </Button>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
      {editingModel && (
        <ModelSettingsDialog
          key={editingModel}
          catalogModel={vendor?.models.find((model) => model.id === editingModel)}
          model={editingModel}
          settings={modelConfigs[editingModel] ?? {}}
          onClose={() => setEditingModel(null)}
          onSave={(settings) => {
            const nextConfigs = { ...modelConfigs, [editingModel]: settings };
            setModelConfigs(nextConfigs);
            setModelChecks((current) => {
              const rest = { ...current };
              delete rest[editingModel];
              return rest;
            });
            setEditingModel(null);
            void persist({ modelConfigs: nextConfigs });
          }}
        />
      )}
    </div>
  );
}
