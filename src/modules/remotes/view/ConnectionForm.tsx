import { t as i18nT } from '../../../core/protocol/i18n';
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeftIcon as ArrowLeft } from '@heroicons/react/24/outline';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { Checkbox } from '../../../ui/Checkbox';
import { ToggleChip } from '../../../ui/ToggleChip';
import { Input } from '../../../ui/Input';
import type { RemoteConnection, RemoteDraft } from '../contract';
import { remotesClient } from './client';
import { refreshRemoteConnections } from './remote-state';
import { ConfirmDialog } from '../../../ui/Dialog';
import { ErrorText } from '../../../ui/Alert';
import { Spinner } from '../../../ui/Spinner';
import { Field } from '../../../ui/Field';
import { errorMessage } from '../../../core/protocol/contract';

const authentication = {
  default: 'remotes.auth_default',
  key: 'remotes.auth_key',
  password: 'remotes.auth_password',
} as const;
type Authentication = keyof typeof authentication;

const MAX_PORT = 65535;

export type ConnectionProject = { id: string; name: string; path?: string };

export function ConnectionForm({
  connection,
  initial,
  onBack,
  onSaved,
  onRemoved,
  onOpenProject,
  projects = [],
  onProjectsRemoved,
  showBack = true,
}: {
  connection?: RemoteConnection;
  initial?: RemoteDraft;
  onBack: () => void;
  showBack?: boolean;
  onSaved: (connection: RemoteConnection) => void;
  onRemoved?: (id: string) => void;
  onOpenProject: (projectId: string) => void;
  projects?: readonly ConnectionProject[];
  onProjectsRemoved?: () => Promise<void> | void;
}) {
  const queryClient = useQueryClient();
  const start = connection ?? initial;
  const [label, setLabel] = useState(start?.label ?? '');
  const passwordMode = connection?.rememberPassword !== undefined;
  const [method, setMethod] = useState<Authentication>(
    passwordMode ? 'password' : start?.keyPath ? 'key' : 'default',
  );
  const [initialUsername = '', initialHost = ''] = passwordMode
    ? connection.host.split('@')
    : ['', start?.host];
  const [host, setHost] = useState(initialHost);
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState('');
  const [rememberPassword, setRememberPassword] = useState(connection?.rememberPassword ?? true);
  const [port, setPort] = useState(start?.port == null ? '' : String(start.port));
  const [keyPath, setKeyPath] = useState(start?.keyPath ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removeConfirm, setRemoveConfirm] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const destination = method === 'password' ? `${username.trim()}@${host.trim()}` : host.trim();
  const canReusePassword =
    connection?.passwordAvailable &&
    destination === connection.host &&
    (port.trim() ? Number(port) : null) === connection.port;

  const selectMethod = (next: Authentication) => {
    if (next === method) return;
    if (next === 'password' && host.includes('@')) {
      const separator = host.lastIndexOf('@');
      setUsername(host.slice(0, separator));
      setHost(host.slice(separator + 1));
    } else if (method === 'password') {
      if (username.trim()) setHost(destination);
      setPassword('');
    }
    setError(null);
    setMethod(next);
  };

  const problem = () => {
    if (!host.trim()) return i18nT('remotes.please_enter_ssh_destination');
    const value = port.trim();
    if (value) {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_PORT)
        return i18nT('remotes.the_port_needs_to', {
          value0: MAX_PORT,
        });
    }
    return null;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!window.nisyro || busy) return;
    const invalid = problem();
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    const input = {
      id: connection?.id ?? null,
      label: label.trim() || undefined,
      host: destination,
      port: port.trim() ? Number(port) : null,
      keyPath: method === 'key' ? keyPath.trim() : null,
      ...(method === 'password' && { rememberPassword, password: password || undefined }),
    };
    try {
      const saved = await remotesClient.save(input);
      await refreshRemoteConnections(queryClient);
      onSaved(saved);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  const remove = async () => {
    if (!window.nisyro || !connection || busy) return;
    setBusy(true);
    setRemoveError(null);
    try {
      await remotesClient.remove(connection.id);
      await refreshRemoteConnections(queryClient);
      await onProjectsRemoved?.();
      setRemoveConfirm(false);
      if (onRemoved) onRemoved(connection.id);
    } catch (cause) {
      setRemoveError(errorMessage(cause));
    }
    setBusy(false);
  };

  const pickKey = async () => {
    if (!window.nisyro || busy) return;
    try {
      const picked = await remotesClient.pickKey();
      if (picked) setKeyPath(picked);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  return (
    <form className="flex min-h-0 flex-col gap-3" onSubmit={(event) => void submit(event)}>
      {showBack && (
        <button
          className="flex w-fit shrink-0 items-center gap-1.5 px-1 pt-1 text-ui-body text-ink-2 transition-colors duration-base hover:text-ink"
          onClick={onBack}
          type="button"
        >
          <ArrowLeft className="size-4" />
          {connection
            ? i18nT('remotes.edit_2', { value0: connection.label })
            : i18nT('remotes.new_connection')}
        </button>
      )}
      <div className="grid min-h-0 grid-cols-1 content-start gap-4 overflow-y-auto p-1">
        <Field label={i18nT('remotes.name')}>
          <Input
            aria-label={i18nT('remotes.connection_name')}
            autoComplete="off"
            onChange={(event) => setLabel(event.target.value)}
            placeholder={i18nT('remotes.optional_default_to_destination')}
            value={label}
          />
        </Field>
        <Field label={i18nT('remotes.ssh_destination')}>
          <Input
            aria-label={i18nT('remotes.ssh_destination')}
            autoComplete="off"
            autoFocus={!connection}
            onChange={(event) => {
              const value = event.target.value;
              if (method === 'password' && value.includes('@')) {
                setUsername(value.slice(0, value.lastIndexOf('@')));
                setHost(value.slice(value.lastIndexOf('@') + 1));
              } else setHost(value);
            }}
            placeholder={i18nT('remotes.user_10_0_0')}
            value={host}
          />
        </Field>

        <Field label={i18nT('remotes.port')}>
          <Input
            aria-label={i18nT('remotes.ssh_port')}
            autoComplete="off"
            inputMode="numeric"
            onChange={(event) => setPort(event.target.value)}
            placeholder="22"
            value={port}
          />
        </Field>
        <fieldset className="grid grid-cols-3 gap-2" disabled={busy}>
          <legend className="sr-only">{i18nT('remotes.authentication')}</legend>
          {(Object.keys(authentication) as Authentication[]).map((option) => (
            <ToggleChip
              key={option}
              className="h-control-sm touch:h-control-lg px-3 text-ui-body"
              pressed={method === option}
              onClick={() => selectMethod(option)}
            >
              {i18nT(authentication[option])}
            </ToggleChip>
          ))}
        </fieldset>
        {method === 'key' && (
          <Field label={i18nT('remotes.private_key_file')}>
            <div className="flex items-center gap-2">
              <Input
                aria-label={i18nT('remotes.private_key_file')}
                autoComplete="off"
                onChange={(event) => setKeyPath(event.target.value)}
                value={keyPath}
              />
              <Button onClick={() => void pickKey()} size="sm" type="button" variant="secondary">
                {i18nT('remotes.choose')}
              </Button>
            </div>
          </Field>
        )}
        {method === 'password' && (
          <>
            <Field label={i18nT('remotes.username')}>
              <Input
                aria-label={i18nT('remotes.username')}
                autoComplete="username"
                placeholder={i18nT('remotes.username_hint')}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
            </Field>
            <Field label={i18nT('remotes.password')}>
              <Input
                aria-label={i18nT('remotes.password')}
                type="password"
                autoComplete="off"
                placeholder={canReusePassword ? i18nT('remotes.keep_password') : undefined}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>
            <label className="flex w-fit items-center gap-2 text-ui-body">
              <Checkbox
                checked={rememberPassword}
                onChange={(event) => setRememberPassword(event.target.checked)}
              />
              {i18nT('remotes.remember_password')}
            </label>
          </>
        )}
        {projects.length > 0 && (
          <Card className="grid gap-1" variant="inset">
            <h3 className="text-ui-callout text-ink-2">
              {i18nT('remotes.projects_using_this_connection')}
            </h3>
            <ul className="grid">
              {projects.map((project) => (
                <li
                  className="flex items-center justify-between gap-3 border-b border-line py-2.5 last:border-0"
                  key={project.id}
                >
                  <div className="flex min-w-0 items-baseline gap-3">
                    <span className="shrink-0 text-ui-body" title={project.name}>
                      {project.name}
                    </span>
                    <span className="truncate text-ui-subhead text-ink-2" title={project.path}>
                      {project.path}
                    </span>
                  </div>
                  <Button
                    disabled={busy}
                    onClick={() => onOpenProject(project.id)}
                    size="sm"
                    type="button"
                    variant="secondary"
                  >
                    {i18nT('remotes.open_project')}
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
      {error && <ErrorText>{error}</ErrorText>}
      {connection && onRemoved && (
        <ConfirmDialog
          busy={busy}
          confirmLabel={i18nT('remotes.confirm_deletion')}
          description={
            projects.length
              ? i18nT('remotes.deleting_the_connection_will', { value0: projects.length })
              : i18nT('remotes.delete_connection_just_add')
          }
          destructive
          error={removeError}
          onConfirm={() => void remove()}
          onOpenChange={(open) => {
            if (!busy) {
              setRemoveConfirm(open);
              setRemoveError(null);
            }
          }}
          open={removeConfirm}
          title={i18nT('remotes.delete_connection')}
        />
      )}
      <div className="flex shrink-0 items-center justify-between gap-2 px-1 pb-1">
        <div className="flex items-center gap-2">
          {connection && onRemoved && (
            <Button
              className="text-ink-2 hover:text-danger"
              disabled={busy}
              onClick={() => setRemoveConfirm(true)}
              type="button"
              variant="ghost"
            >
              {i18nT('remotes.delete_connection')}
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button disabled={busy} onClick={onBack} type="button" variant="ghost">
            {i18nT('remotes.cancel')}
          </Button>
          <Button
            disabled={
              busy ||
              !host.trim() ||
              (method === 'key' && !keyPath.trim()) ||
              (method === 'password' && (!username.trim() || (!password && !canReusePassword)))
            }
            type="submit"
          >
            {busy && <Spinner />}
            {connection ? i18nT('remotes.save') : i18nT('remotes.save_and_connect')}
          </Button>
        </div>
      </div>
    </form>
  );
}
