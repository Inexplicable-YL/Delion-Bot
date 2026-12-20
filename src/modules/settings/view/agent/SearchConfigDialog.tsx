import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PencilIcon as Pencil,
  PlusIcon as Plus,
  TrashIcon as Trash2,
} from '@heroicons/react/24/outline';
import { Button } from '../../../../ui/Button';
import { EmptyState } from '../../../../ui/EmptyState';
import { Input } from '../../../../ui/Input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../../ui/Select';
import { Textarea } from '../../../../ui/Textarea';
import type {
  WebSearchEntry,
  WebSearchEntryInput,
  WebSearchKeySource,
} from '../../../../core/protocol/capabilities';
import { Switch } from '../../../../ui/Switch';
import { ErrorText } from '../../../../ui/Alert';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../../../../ui/Dialog';
import { Field } from '../../../../ui/Field';
import { capabilitiesClient } from '../client';
import { errorMessage } from '../../../../core/protocol/contract';

const webSearchProviderLabels: Record<WebSearchEntry['provider'], string> = {
  deepseek: 'DeepSeek',
  brave: 'Brave Search API',
  google: 'settings.google_search',
  custom: 'settings.custom_endpoint',
};

const providers = Object.keys(webSearchProviderLabels) as WebSearchEntry['provider'][];

function parseHeaders(
  text: string,
): { ok: true; headers: Record<string, string> } | { ok: false; error: string } {
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const index = line.indexOf(':');
    if (index <= 0 || !line.slice(index + 1).trim())
      return {
        ok: false,
        error: i18nT('settings.request_header_format_error', { value0: line.trim() }),
      };
    headers[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return { ok: true, headers };
}

const headersText = (headers: Record<string, string> | undefined) =>
  Object.entries(headers ?? {})
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');

const headerAreaClass = 'min-h-20 resize-y py-2 font-mono text-ui-subhead';

export function SearchConfigDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ['capabilities', 'webSearchEntries'],
    queryFn: () => capabilitiesClient.listWebSearchEntries(),
  });
  const entries = list.data;
  const setEntries = (next: WebSearchEntry[]) =>
    queryClient.setQueryData(['capabilities', 'webSearchEntries'], next);
  const [draft, setDraft] = useState<WebSearchEntryInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shownError = error ?? (list.error ? errorMessage(list.error) : null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const remove = async (id: string) => {
    if (!window.nisyro || busy) return;
    setBusy(true);
    try {
      setEntries(await capabilitiesClient.removeWebSearchEntry(id));
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
    setConfirmDeleteId(null);
  };

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent>
        {draft ? (
          <EntryForm
            draft={draft}
            busy={busy}
            error={shownError}
            onCancel={() => {
              setDraft(null);
              setError(null);
            }}
            onBusy={setBusy}
            onError={setError}
            onSaved={(list) => {
              setEntries(list);
              setDraft(null);
              setError(null);
            }}
          />
        ) : (
          <>
            <DialogTitle>{i18nT('settings.search_service')}</DialogTitle>
            <DialogDescription>
              {i18nT('settings.manage_search_service_configuration')}
            </DialogDescription>
            <ul className="mt-4 flex flex-col gap-2">
              {(entries ?? []).map((entry) => (
                <li
                  className="flex items-center gap-3 rounded-card border px-3 py-2.5"
                  key={entry.id}
                >
                  <div className="min-w-0 flex-1 grid gap-0.5">
                    <span className="truncate text-ui-body">{entry.name}</span>
                    <span className="text-ui-subhead text-ink-2">
                      {i18nT(webSearchProviderLabels[entry.provider])}
                      {entry.provider === 'deepseek' ? i18nT('settings.pay_per_view') : ''}
                    </span>
                  </div>
                  {confirmDeleteId === entry.id ? (
                    <Button
                      disabled={busy}
                      onClick={() => void remove(entry.id)}
                      size="sm"
                      variant="destructive"
                    >
                      {i18nT('settings.confirm_deletion')}
                    </Button>
                  ) : (
                    <>
                      <Button
                        aria-label={i18nT('settings.edit_3', { value0: entry.name })}
                        disabled={busy}
                        onClick={() => {
                          setConfirmDeleteId(null);
                          setDraft(entry);
                        }}
                        size="icon-xs"
                        title={i18nT('settings.edit')}
                        variant="ghost"
                      >
                        <Pencil />
                      </Button>
                      <Button
                        aria-label={i18nT('settings.delete', { value0: entry.name })}
                        disabled={busy}
                        onClick={() => setConfirmDeleteId(entry.id)}
                        size="icon-xs"
                        title={i18nT('settings.delete_including_key_need')}
                        variant="ghost"
                      >
                        <Trash2 />
                      </Button>
                    </>
                  )}
                </li>
              ))}
              {entries?.length === 0 && (
                <li>
                  <EmptyState title={i18nT('settings.there_is_no_search')} />
                </li>
              )}
            </ul>
            <Button
              className="mt-3 w-full"
              disabled={busy}
              onClick={() =>
                setDraft({ name: '', provider: 'deepseek', apiKey: '', useForFetch: false })
              }
              size="sm"
              type="button"
              variant="outline"
            >
              <Plus />
              {i18nT('settings.add_search_service')}
            </Button>
          </>
        )}
        {shownError && !draft && <ErrorText className="mt-2">{shownError}</ErrorText>}
      </DialogContent>
    </Dialog>
  );
}

function EntryForm({
  busy,
  draft,
  error,
  onBusy,
  onCancel,
  onError,
  onSaved,
}: {
  busy: boolean;
  draft: WebSearchEntryInput;
  error: string | null;
  onBusy: (value: boolean) => void;
  onCancel: () => void;
  onError: (message: string | null) => void;
  onSaved: (entries: WebSearchEntry[]) => void;
}) {
  const [provider, setProvider] = useState<WebSearchEntry['provider']>(draft.provider);
  const [name, setName] = useState(draft.name);
  const [apiKey, setApiKey] = useState('apiKey' in draft ? draft.apiKey : '');
  const [cx, setCx] = useState(draft.provider === 'google' ? draft.cx : '');
  const [url, setUrl] = useState(draft.provider === 'custom' ? draft.url : '');
  const [body, setBody] = useState(draft.provider === 'custom' ? (draft.body ?? '') : '');
  const [headers, setHeaders] = useState(
    draft.provider === 'custom' ? headersText(draft.headers) : '',
  );
  const [useForFetch, setUseForFetch] = useState(
    draft.provider === 'deepseek' ? draft.useForFetch : false,
  );
  const [keySources, setKeySources] = useState<WebSearchKeySource[] | null>(null);
  const [sourceId, setSourceId] = useState('');

  const save = async () => {
    if (!window.nisyro || busy) return;
    onBusy(true);
    const base = { id: draft.id, name: name.trim() };
    const saveEntry = async () => {
      if (provider === 'brave')
        onSaved(
          await capabilitiesClient.saveWebSearchEntry({
            ...base,
            provider: 'brave',
            apiKey: apiKey.trim(),
          }),
        );
      else if (provider === 'google')
        onSaved(
          await capabilitiesClient.saveWebSearchEntry({
            ...base,
            provider: 'google',
            apiKey: apiKey.trim(),
            cx: cx.trim(),
          }),
        );
      else if (provider === 'deepseek')
        onSaved(
          await capabilitiesClient.saveWebSearchEntry({
            ...base,
            provider: 'deepseek',
            apiKey: apiKey.trim(),
            useForFetch,
          }),
        );
      else {
        const parsed = parseHeaders(headers);
        if (!parsed.ok) {
          onError(parsed.error);
          return;
        }
        onSaved(
          await capabilitiesClient.saveWebSearchEntry({
            ...base,
            provider: 'custom',
            url: url.trim(),
            ...(body.trim() ? { body: body.trim() } : {}),
            ...(Object.keys(parsed.headers).length > 0 ? { headers: parsed.headers } : {}),
          }),
        );
      }
    };
    try {
      await saveEntry();
    } catch (cause) {
      onError(errorMessage(cause));
    }
    onBusy(false);
  };

  const importKey = async (id?: string) => {
    if (!window.nisyro || busy) return;
    onBusy(true);
    onError(null);
    const importFromProvider = async () => {
      const sources = keySources ?? (await capabilitiesClient.listWebSearchKeySources());
      setKeySources(sources);
      if (sources.length === 0) {
        onError(i18nT('settings.no_deepseek_model_supplier'));
        return;
      }
      const target = id ?? sources[0]!.id;
      setSourceId(target);
      const key = await capabilitiesClient.readWebSearchKey(target);
      if (!key) {
        onError(i18nT('settings.import_failed_no_keys'));
        return;
      }
      setApiKey(key);
    };
    try {
      await importFromProvider();
    } catch (cause) {
      onError(errorMessage(cause));
    }
    onBusy(false);
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <DialogTitle>
        {draft.id ? i18nT('settings.edit_search_service') : i18nT('settings.add_search_service')}
      </DialogTitle>
      <div className="mt-4 flex flex-col gap-4">
        <div
          aria-label={i18nT('settings.search_service_type')}
          className="flex flex-wrap gap-2"
          role="radiogroup"
        >
          {providers.map((id) => (
            <Button
              aria-pressed={provider === id}
              disabled={busy}
              key={id}
              onClick={() => {
                if (provider === id) return;
                setProvider(id);
                setApiKey('');
                setSourceId('');
                setKeySources(null);
              }}
              size="sm"
              type="button"
              variant={provider === id ? 'default' : 'outline'}
            >
              {i18nT(webSearchProviderLabels[id])}
            </Button>
          ))}
        </div>
        <Field label={i18nT('settings.name')}>
          <Input
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
            placeholder={i18nT('settings.differentiate_purposes_or_accounts')}
            required
            value={name}
          />
        </Field>
        {provider === 'brave' && (
          <Field label="API Key" hint={i18nT('settings.use_brave_s_llm')}>
            <Input
              autoComplete="off"
              onChange={(event) => setApiKey(event.target.value)}
              placeholder="BSA…"
              required
              spellCheck={false}
              type="password"
              value={apiKey}
            />
          </Field>
        )}
        {provider === 'google' && (
          <>
            <Field label="API Key">
              <Input
                autoComplete="off"
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="AIza…"
                required
                spellCheck={false}
                type="password"
                value={apiKey}
              />
            </Field>
            <Field label={i18nT('settings.search_engine_id_cx')}>
              <Input
                autoComplete="off"
                onChange={(event) => setCx(event.target.value)}
                placeholder={i18nT('settings.search_engine_id_for')}
                required
                spellCheck={false}
                value={cx}
              />
            </Field>
          </>
        )}
        {provider === 'deepseek' && (
          <>
            <Field label="API Key" hint={i18nT('settings.billing_based_on_successful')}>
              <Input
                autoComplete="off"
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="sk-…"
                required
                spellCheck={false}
                type="password"
                value={apiKey}
              />
            </Field>
            {keySources && keySources.length > 1 ? (
              <Select value={sourceId} onValueChange={(value) => void importKey(value)}>
                <SelectTrigger
                  aria-label={i18nT('settings.select_the_deepseek_vendor')}
                  className="w-full text-ui-body"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {keySources.map((source) => (
                    <SelectItem key={source.id} value={source.id}>
                      {source.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <span className="text-ui-subhead text-ink-2">
                  {i18nT('settings.already_configured_a_deepseek')}
                </span>
                <Button
                  disabled={busy}
                  onClick={() => void importKey()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {i18nT('settings.import_existing_api')}
                </Button>
              </div>
            )}
            <div className="flex items-start justify-between gap-3 rounded-card border p-3">
              <div className="grid gap-0.5">
                <span className="text-ui-body">{i18nT('settings.web_page_reading_also')}</span>
                <span className="text-ui-subhead text-ink-2">
                  {i18nT('settings.web_fetch_changes_to')}
                </span>
              </div>
              <Switch
                checked={useForFetch}
                label={i18nT('settings.web_page_reading_also')}
                onChange={setUseForFetch}
              />
            </div>
          </>
        )}
        {provider === 'custom' && (
          <>
            <Field
              label={i18nT('settings.endpoint_address')}
              hint={
                <>
                  {i18nT('settings.use')}
                  {'{query}'}、{'{count}'} {i18nT('settings.placeholder_search_terms_and')}{' '}
                  {'{query}'}
                  {i18nT('settings.the_get_request_by')}
                </>
              }
            >
              <Input
                autoComplete="off"
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://example.com/search?q={query}"
                required
                spellCheck={false}
                type="url"
                value={url}
              />
            </Field>
            <Field label={i18nT('settings.request_body_optional_use')}>
              <Textarea
                className={headerAreaClass}
                onChange={(event) => setBody(event.target.value)}
                placeholder={'{ "query": "{query}", "max_results": {count} }'}
                rows={3}
                spellCheck={false}
                value={body}
              />
            </Field>
            <Field label={i18nT('settings.custom_request_header_optional')}>
              <Textarea
                className={headerAreaClass}
                onChange={(event) => setHeaders(event.target.value)}
                placeholder={'Authorization: Bearer …\nX-API-Key: …'}
                rows={3}
                spellCheck={false}
                value={headers}
              />
            </Field>
          </>
        )}
      </div>
      {error && <ErrorText className="mt-2">{error}</ErrorText>}
      <div className="flex items-center justify-end gap-2 pt-4">
        <Button disabled={busy} onClick={onCancel} type="button" variant="ghost">
          {i18nT('settings.cancel')}
        </Button>
        <Button disabled={busy} type="submit">
          {i18nT('settings.save')}
        </Button>
      </div>
    </form>
  );
}
