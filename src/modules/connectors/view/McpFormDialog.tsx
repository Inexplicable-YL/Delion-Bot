import { t as i18nT } from '../../../core/protocol/i18n';
import { useRef, useState } from 'react';
import { PlusIcon, TrashIcon } from '@heroicons/react/24/outline';
import { Button } from '../../../ui/Button';
import { IconButton } from '../../../ui/IconButton';
import { Input } from '../../../ui/Input';
import { Textarea } from '../../../ui/Textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import type { McpServerView, McpTransportConfig } from '../../../core/protocol/capabilities';
import { mcpUpdatePatch, parseMcpForm } from './mcp-logic';
import { ErrorText } from '../../../ui/Alert';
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
import { capabilitiesClient } from './client';
import { errorMessage } from '../../../core/protocol/contract';

export type McpEditState = { mode: 'create' } | { mode: 'edit'; server: McpServerView } | null;

const codeAreaClass = 'min-h-20 resize-y py-2 font-mono text-ui-subhead';
const transports = [
  {
    value: 'http',
    label: 'connectors.remote_http',
    hint: 'connectors.use_streamable_http_connections',
  },
  { value: 'sse', label: 'connectors.remote_sse', hint: 'connectors.use_sse' },
  {
    value: 'stdio',
    label: 'connectors.local_command_stdio',
    hint: 'connectors.after_saving_nisyro_will',
  },
] as const;
const secretHint = 'connectors.the_value_is_encrypted';

export function McpFormDialog({
  editing,
  onClose,
  onSaved,
}: {
  editing: Exclude<McpEditState, null>;
  onClose: () => void;
  onSaved: (views: McpServerView[]) => void;
}) {
  const isEdit = editing.mode === 'edit';
  const [transport, setTransport] = useState<McpTransportConfig['transport']>(
    isEdit ? editing.server.transport : 'http',
  );
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(isEdit ? editing.server.name : '');
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [envText, setEnvText] = useState('');
  const [url, setUrl] = useState('');
  const [headers, setHeaders] = useState([{ id: 'first', name: '', value: '' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!window.nisyro || busy) return;
    const parsed = parseMcpForm(
      { transport, name, command, argsText, envText, url, headers },
      { isEdit },
    );
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setBusy(true);
    setError(null);
    const saveServer = async () => {
      const views = isEdit
        ? await capabilitiesClient.updateMcpServer({
            id: editing.server.id,
            patch: mcpUpdatePatch(parsed.value),
          })
        : await capabilitiesClient.addMcpServer(parsed.value);
      onSaved(views);
      onClose();
    };
    try {
      await saveServer();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  return (
    <Dialog onOpenChange={(open) => !open && !busy && onClose()} open>
      <DialogContent
        className="flex flex-col overflow-hidden p-0"
        size="lg"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          nameInput.current?.focus();
        }}
      >
        <div className="shrink-0 px-6 pt-6 pb-4">
          <DialogHeader>
            <DialogTitle>
              {isEdit
                ? i18nT('connectors.edit', { value0: editing.server.name })
                : i18nT('connectors.add_custom_connector')}
            </DialogTitle>
            <DialogClose disabled={busy} />
          </DialogHeader>
          <DialogDescription>
            {isEdit
              ? i18nT('connectors.connection_fields_left_blank')
              : i18nT(transports.find(({ value }) => value === transport)!.hint)}
          </DialogDescription>
        </div>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="min-h-0 overflow-y-auto">
            <fieldset className="grid min-w-0 gap-4 px-6 pt-2 pb-6" disabled={busy}>
              <Field label={i18nT('connectors.name')}>
                <Input
                  autoComplete="off"
                  onChange={(event) => setName(event.target.value)}
                  placeholder={i18nT('connectors.enter_the_connector_name')}
                  ref={nameInput}
                  required
                  value={name}
                />
              </Field>
              {!isEdit && (
                <Field label={i18nT('connectors.type')}>
                  <Select
                    disabled={busy}
                    value={transport}
                    onValueChange={(value) => {
                      const option = transports.find((option) => option.value === value);
                      if (option) {
                        setTransport(option.value);
                        setError(null);
                      }
                    }}
                  >
                    <SelectTrigger className="w-full text-ui-body">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {transports.map(({ value, label }) => (
                        <SelectItem key={value} value={value}>
                          {i18nT(label)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {transport === 'stdio' ? (
                <>
                  <Field label={i18nT('connectors.command')}>
                    <Input
                      autoComplete="off"
                      onChange={(event) => setCommand(event.target.value)}
                      placeholder={isEdit ? i18nT('connectors.leave_blank_to_leave') : 'npx'}
                      required={!isEdit}
                      spellCheck={false}
                      value={command}
                    />
                  </Field>
                  <Field label={i18nT('connectors.parameters_one_per_line')}>
                    <Textarea
                      className={codeAreaClass}
                      onChange={(event) => setArgsText(event.target.value)}
                      placeholder={'-y\n@modelcontextprotocol/server-weather'}
                      rows={3}
                      spellCheck={false}
                      value={argsText}
                    />
                  </Field>
                  <Field
                    label={i18nT('connectors.environment_variables_key_value')}
                    hint={
                      <>
                        {i18nT('connectors.the_child_process_inherits')}
                        {i18nT(secretHint)}
                      </>
                    }
                  >
                    <Textarea
                      className={codeAreaClass}
                      onChange={(event) => setEnvText(event.target.value)}
                      placeholder={'WEATHER_API_KEY=…'}
                      rows={3}
                      spellCheck={false}
                      value={envText}
                    />
                  </Field>
                </>
              ) : (
                <>
                  <Field label={i18nT('connectors.server_url')}>
                    <Input
                      autoComplete="off"
                      onChange={(event) => setUrl(event.target.value)}
                      placeholder={
                        isEdit
                          ? i18nT('connectors.leave_blank_to_leave')
                          : transport === 'sse'
                            ? 'https://example.com/sse'
                            : 'https://example.com/mcp'
                      }
                      required={!isEdit}
                      spellCheck={false}
                      value={url}
                    />
                  </Field>
                  <fieldset className="grid min-w-0 gap-2">
                    <legend className="mb-2 text-ui-body">
                      {i18nT('connectors.http_headers')}
                    </legend>
                    {headers.map((header, index) => (
                      <div className="flex items-start gap-2" key={header.id}>
                        <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
                          <Input
                            aria-label={i18nT('connectors.header_name', {
                              value0: index + 1,
                            })}
                            autoComplete="off"
                            onChange={(event) => {
                              const name = event.target.value;
                              setHeaders((rows) =>
                                rows.map((row) => (row.id === header.id ? { ...row, name } : row)),
                              );
                            }}
                            placeholder={i18nT('connectors.name')}
                            spellCheck={false}
                            value={header.name}
                          />
                          <Input
                            aria-label={i18nT('connectors.header_value', {
                              value0: index + 1,
                            })}
                            autoComplete="off"
                            onChange={(event) => {
                              const value = event.target.value;
                              setHeaders((rows) =>
                                rows.map((row) => (row.id === header.id ? { ...row, value } : row)),
                              );
                            }}
                            placeholder={i18nT('connectors.value')}
                            spellCheck={false}
                            value={header.value}
                          />
                        </div>
                        {headers.length > 1 && (
                          <IconButton
                            aria-label={i18nT('connectors.remove_header', {
                              value0: index + 1,
                            })}
                            onClick={() =>
                              setHeaders((rows) => rows.filter(({ id }) => id !== header.id))
                            }
                          >
                            <TrashIcon />
                          </IconButton>
                        )}
                      </div>
                    ))}
                    <p className="text-ui-subhead text-ink-2">{i18nT(secretHint)}</p>
                    <Button
                      className="justify-self-start"
                      onClick={() => {
                        const id = crypto.randomUUID();
                        setHeaders((rows) => [...rows, { id, name: '', value: '' }]);
                      }}
                      size="sm"
                      variant="ghost"
                    >
                      <PlusIcon />
                      {i18nT('connectors.add_header')}
                    </Button>
                  </fieldset>
                </>
              )}
            </fieldset>
          </div>
          <DialogFooter className="mt-0 shrink-0 justify-between border-t border-line px-6 py-4">
            {error && <ErrorText className="basis-full wrap-anywhere">{error}</ErrorText>}
            <Button disabled={busy} onClick={onClose} variant="secondary">
              {i18nT('connectors.cancel')}
            </Button>
            <Button
              disabled={
                busy || !name.trim() || (!isEdit && !(transport === 'stdio' ? command : url).trim())
              }
              type="submit"
              variant="accent"
            >
              {busy
                ? i18nT('connectors.saving')
                : isEdit
                  ? i18nT('connectors.save')
                  : i18nT('connectors.add_connector')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
