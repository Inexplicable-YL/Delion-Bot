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
    enabled: Boolean(window.delionBot),
    retry: false,
  });
  const catalog: LlmCatalogProvider[] | null =
    catalogQuery.data ?? (catalogQuery.isError ? [] : null);

  if (!window.delionBot) {
    return (
      <DesktopOnlyNotice
        description="模型服务的凭据不会暴露给浏览器。"
        title="模型服务仅在 Delion Bot 桌面端可用"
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
    if (!window.delionBot || verifyBusy || (vendor ? !selected : !baseUrl.trim())) return;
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
    if (state === 'busy' || !window.delionBot || !selected) return;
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
        <h2 className="text-ui-large-title">配置模型服务</h2>
        <p className="text-ui-body text-ink-2">
          选择 Pi 内置的厂商，或自定义模型服务，密钥加密保存于本机。
        </p>
      </header>
      <StepGuide
        steps={[
          {
            title: '选择服务商',
            content: (
              <div className="grid">
                <StepSelect
                  disabled={catalog === null}
                  key={catalog === null ? 'loading' : 'ready'}
                  label="服务商"
                  onValueChange={chooseVendor}
                  placeholder="正在读取厂商目录…"
                  value={catalog === null ? undefined : vendorId}
                >
                  {catalog?.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                  <SelectItem value={CUSTOM}>自定义</SelectItem>
                </StepSelect>
                <Collapse open={custom}>
                  <div className="grid gap-4 pt-4">
                    <label className="grid gap-2">
                      <span className="text-ui-headline text-ink-2">名称</span>
                      <Input
                        size="lg"
                        autoComplete="off"
                        onChange={(event) => setName(event.target.value)}
                        placeholder="给这个服务起个名字"
                        required
                        value={name}
                      />
                    </label>
                    <StepSelect
                      label="API 协议"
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
                      <span className="text-ui-headline text-ink-2">API 地址</span>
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
            title: '填写密钥并检测',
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
                      aria-label="检测连接"
                      className="hover:text-ink-2 disabled:cursor-not-allowed"
                      disabled={verifyBusy || (vendor ? !selected : !baseUrl.trim())}
                      onClick={() => void verify()}
                      title="检测连接"
                    >
                      {verifyBusy ? <Spinner /> : <PlugZap aria-hidden="true" />}
                    </IconButton>
                    <IconButton
                      aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                      className="hover:text-ink-2"
                      onClick={() => setShowKey((value) => !value)}
                      title={showKey ? '隐藏 API Key' : '显示 API Key'}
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
                        导入模型（{detected.length}）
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
            title: '选择模型',
            content: (
              <div className="grid gap-4">
                <StepSelect
                  disabled={options.length === 0}
                  key={options.length === 0 ? 'empty' : 'ready'}
                  label="模型"
                  onValueChange={(value) => {
                    setModel(value);
                    if (vendor) setVerifyResult(null);
                  }}
                  placeholder="先检测连接，导入可用模型"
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
                    自定义服务没有预设模型，检测后从列表导入。
                  </span>
                )}
                {error && <ErrorText size="sm">{error}</ErrorText>}
                <StepButton
                  busyLabel="保存中…"
                  disabled={options.length === 0}
                  idleLabel="保存并完成"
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
