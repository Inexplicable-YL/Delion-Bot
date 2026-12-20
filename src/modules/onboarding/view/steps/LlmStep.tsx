import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  BoltIcon as PlugZap,
  CheckCircleIcon as CircleCheck,
  EyeIcon as Eye,
  EyeSlashIcon as EyeOff,
  QueueListIcon as ListPlus,
  XCircleIcon as CircleX,
} from '@heroicons/react/24/outline';
import { DesktopOnlyNotice } from '../../../../ui/DesktopOnlyNotice';
import { SelectItem } from '../../../../ui/Select';
import { StepButton, StepSelect, type StepButtonState } from '../StepControls';
import { StepGuide } from '../StepGuide';
import { StepModelImportDialog } from './StepModelImport';
import { capModels } from './model-import';
import {
  customApiOptions,
  customApiSchema,
  type CustomApi,
  type LlmCatalogProvider,
  type LlmVerifyResult,
} from '../../../../core/protocol/llm';
import { ErrorText } from '../../../../ui/Alert';
import { Spinner } from '../../../../ui/Spinner';
import { IconButton } from '../../../../ui/IconButton';
import { Button } from '../../../../ui/Button';
import { Collapse } from '../../../../ui/Collapse';
import { Input } from '../../../../ui/Input';
import { llmClient } from '../client';
import { errorMessage } from '../../../../core/protocol/contract';

const CUSTOM = 'custom';

export function LlmStep({ onDone }: { onDone: () => void }) {
  const [vendorChoice, setVendorChoice] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [api, setApi] = useState<CustomApi>('openai-completions');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyResult, setVerifyResult] = useState<LlmVerifyResult | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [state, setState] = useState<StepButtonState>('idle');
  const [error, setError] = useState<string | null>(null);

  const catalogQuery = useQuery({
    queryKey: ['llm', 'catalog'],
    queryFn: () => llmClient.catalog(),
    enabled: Boolean(window.nisyro),
    retry: false,
  });
  const catalog: LlmCatalogProvider[] | null =
    catalogQuery.data ?? (catalogQuery.isError ? [] : null);

  if (!window.nisyro) {
    return (
      <DesktopOnlyNotice
        description={i18nT('onboarding.credentials_for_the_model')}
        title={i18nT('onboarding.model_serving_is_only')}
      />
    );
  }

  const vendorId =
    vendorChoice ?? (catalog?.some(({ id }) => id === 'deepseek') ? 'deepseek' : CUSTOM);
  const vendor = catalog?.find(({ id }) => id === vendorId);
  const custom = catalog !== null && !vendor;
  const options = vendor ? vendor.models.map(({ id }) => id) : models;
  const selected = options.includes(model) ? model : (options[0] ?? '');

  const detected = verifyResult?.ok ? (verifyResult.models ?? []) : [];

  const chooseVendor = (id: string) => {
    setVendorChoice(id);
    setName('');
    setModels([]);
    setModel('');
    setVerifyResult(null);
    setImportOpen(false);
    setImportNotice(null);
  };

  const verify = async () => {
    if (!window.nisyro || verifyBusy || (vendor ? !selected : !baseUrl.trim())) return;
    setVerifyBusy(true);
    setVerifyResult(null);
    setImportNotice(null);
    const check = async () => {
      const result = vendor
        ? await llmClient.verifyModel({
            piProvider: vendor.id,
            apiKey: apiKey || undefined,
            model: selected,
          })
        : await llmClient.verify({ api, baseUrl: baseUrl.trim(), apiKey: apiKey || undefined });
      setVerifyResult(result);
      if (result.baseUrl) setBaseUrl(result.baseUrl);
    };
    try {
      await check();
    } catch (cause) {
      setVerifyResult({ ok: false, message: errorMessage(cause) });
    }
    setVerifyBusy(false);
  };

  const importModels = (picked: string[]) => {
    const { models: next, notice } = capModels(picked);
    setModels(next);
    setModel(next.includes(selected) ? selected : (next[0] ?? ''));
    setImportNotice(notice);
    setImportOpen(false);
  };

  const save = async () => {
    if (state === 'busy' || !window.nisyro || !selected) return;
    setState('busy');
    setError(null);
    const provider = vendor
      ? {
          name: vendor.name,
          apiKey: apiKey || undefined,
          models: [selected],
          piProvider: vendor.id,
        }
      : {
          name: name.trim(),
          api,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey || undefined,
          models: [selected, ...models.filter((item) => item !== selected)],
          piProvider: null,
        };
    try {
      await llmClient.save(provider);
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
      setState('idle');
    }
  };

  return (
    <form
      className="grid gap-7"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <header className="grid gap-2">
        <h2 className="text-ui-large-title">{i18nT('onboarding.configure_model_service')}</h2>
        <p className="text-ui-body text-ink-2">{i18nT('onboarding.select_pi_s_built')}</p>
      </header>
      <StepGuide
        steps={[
          {
            title: i18nT('onboarding.choose_a_service_provider'),
            content: (
              <div className="grid">
                <StepSelect
                  disabled={catalog === null}
                  key={catalog === null ? 'loading' : 'ready'}
                  label={i18nT('onboarding.service_provider')}
                  onValueChange={chooseVendor}
                  placeholder={i18nT('onboarding.reading_manufacturer_catalog')}
                  value={catalog === null ? undefined : vendorId}
                >
                  {catalog?.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                  <SelectItem value={CUSTOM}>{i18nT('onboarding.customize')}</SelectItem>
                </StepSelect>
                <Collapse open={custom}>
                  <div className="grid gap-4 pt-4">
                    <label className="grid gap-2">
                      <span className="text-ui-headline text-ink-2">
                        {i18nT('onboarding.name')}
                      </span>
                      <Input
                        size="lg"
                        autoComplete="off"
                        onChange={(event) => setName(event.target.value)}
                        placeholder={i18nT('onboarding.give_this_service_a')}
                        required
                        value={name}
                      />
                    </label>
                    <StepSelect
                      label={i18nT('onboarding.api_protocol')}
                      value={api}
                      disabled={verifyBusy}
                      onValueChange={(value) => {
                        setApi(customApiSchema.parse(value));
                        setVerifyResult(null);
                        setImportNotice(null);
                      }}
                    >
                      {customApiSchema.options.map((value) => (
                        <SelectItem key={value} value={value}>
                          {customApiOptions[value].label}
                        </SelectItem>
                      ))}
                    </StepSelect>
                    <label className="grid gap-2">
                      <span className="text-ui-headline text-ink-2">
                        {i18nT('onboarding.api_address')}
                      </span>
                      <Input
                        size="lg"
                        autoComplete="off"
                        onChange={(event) => setBaseUrl(event.target.value)}
                        placeholder={customApiOptions[api].placeholder}
                        required
                        value={baseUrl}
                      />
                    </label>
                  </div>
                </Collapse>
              </div>
            ),
          },
          {
            title: i18nT('onboarding.fill_in_the_key'),
            content: (
              <div className="grid gap-2.5">
                <div className="relative">
                  <Input
                    size="lg"
                    aria-label="API Key"
                    autoComplete="off"
                    className="pr-16"
                    onChange={(event) => setApiKey(event.target.value)}
                    placeholder="sk-…"
                    required
                    type={showKey ? 'text' : 'password'}
                    value={apiKey}
                  />
                  <div className="absolute inset-y-0 right-0.5 flex items-center gap-1">
                    <IconButton
                      aria-label={i18nT('onboarding.check_connection')}
                      className="hover:text-ink-2 disabled:cursor-not-allowed"
                      disabled={verifyBusy || (vendor ? !selected : !baseUrl.trim())}
                      onClick={() => void verify()}
                      title={i18nT('onboarding.check_connection')}
                    >
                      {verifyBusy ? <Spinner /> : <PlugZap aria-hidden="true" />}
                    </IconButton>
                    <IconButton
                      aria-label={
                        showKey
                          ? i18nT('onboarding.hide_api_key')
                          : i18nT('onboarding.show_api_key')
                      }
                      className="hover:text-ink-2"
                      onClick={() => setShowKey((value) => !value)}
                      title={
                        showKey
                          ? i18nT('onboarding.hide_api_key')
                          : i18nT('onboarding.show_api_key')
                      }
                    >
                      {showKey ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                    </IconButton>
                  </div>
                </div>
                {(verifyResult || importNotice) && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    {verifyResult && (
                      <p
                        className={`flex min-w-0 flex-1 items-start gap-1.5 text-ui-subhead ${
                          verifyResult.ok ? 'text-success' : 'text-danger'
                        }`}
                        role="status"
                      >
                        {verifyResult.ok ? (
                          <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                        ) : (
                          <CircleX className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                        )}
                        <span className="min-w-0 break-words">{verifyResult.message}</span>
                      </p>
                    )}
                    {detected.length > 0 && (
                      <Button onClick={() => setImportOpen(true)} variant="outline">
                        <ListPlus aria-hidden="true" />
                        {i18nT('onboarding.import_model_2')}
                        {detected.length}）
                      </Button>
                    )}
                  </div>
                )}
                {importNotice && (
                  <p className="text-ui-subhead text-ink-2" role="status">
                    {importNotice}
                  </p>
                )}
              </div>
            ),
          },
          {
            title: i18nT('onboarding.select_model'),
            content: (
              <div className="grid gap-4">
                <StepSelect
                  disabled={options.length === 0}
                  key={options.length === 0 ? 'empty' : 'ready'}
                  label={i18nT('onboarding.model')}
                  onValueChange={(value) => {
                    setModel(value);
                    if (vendor) setVerifyResult(null);
                  }}
                  placeholder={i18nT('onboarding.first_detect_the_connection')}
                  value={selected === '' ? undefined : selected}
                >
                  {vendor
                    ? vendor.models.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.name}
                        </SelectItem>
                      ))
                    : models.map((item) => (
                        <SelectItem key={item} value={item}>
                          {item}
                        </SelectItem>
                      ))}
                </StepSelect>
                {custom && models.length === 0 && (
                  <span className="text-ui-subhead text-ink-2">
                    {i18nT('onboarding.custom_services_do_not')}
                  </span>
                )}
                {error && <ErrorText size="sm">{error}</ErrorText>}
                <StepButton
                  busyLabel={i18nT('onboarding.saving')}
                  disabled={options.length === 0}
                  idleLabel={i18nT('onboarding.save_and_complete')}
                  state={state}
                />
              </div>
            ),
          },
        ]}
      />
      <StepModelImportDialog
        onConfirm={importModels}
        onOpenChange={setImportOpen}
        open={importOpen}
        options={detected}
        preselected={models}
      />
    </form>
  );
}
