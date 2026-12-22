import { useState } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AdjustmentsVerticalIcon as Settings2,
  PlusIcon as Plus,
} from '@heroicons/react/24/outline';
import { Button } from '../../../../ui/Button';
import { Input } from '../../../../ui/Input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../../ui/Select';
import { cn } from '../../../../ui/cn';
import type {
  RemoteConnection,
  RemoteDraft,
  SshConfigHost,
} from '../../../../modules/remotes/contract';
import { usePreferences } from '../../shell/preferences';
import { useWorkspaceStore } from '../../../../modules/workspace/view';
import {
  ConnectionForm,
  DirectoryBrowser,
  SetupProgress,
  channelDot,
  refreshRemoteConnections,
  remoteConnectionsQuery,
  remotesClient,
  sshConfigHostsQuery,
  tildePath,
  useRemoteChannels,
  useRemoteState,
} from '../../../../modules/remotes/view';
import { useNavigationStore } from '../../navigation/view';
import { forgetRemoteProjects, projectsOfConnection } from './connection-projects';
import { ErrorText } from '../../../../ui/Alert';
import { Spinner } from '../../../../ui/Spinner';
import { Dialog, DialogContent, DialogTitle } from '../../../../ui/Dialog';
import { Field } from '../../../../ui/Field';
import { errorMessage } from '../../../../core/protocol/contract';
import { t } from '../../../../core/protocol/i18n';

const NEW_CONNECTION = '__new__';
const configValue = (alias: string) => `config:${alias}`;

type Mode =
  | { kind: 'browse'; savedId?: string }
  | { kind: 'form'; connection?: RemoteConnection; initial?: RemoteDraft };

const draftOf = (connection: RemoteConnection): RemoteDraft => ({
  ...(connection.rememberPassword !== undefined && { remoteId: connection.id }),
  label: connection.label,
  host: connection.host,
  port: connection.port,
  keyPath: connection.keyPath,
});

const destinationOf = (connection: Pick<RemoteConnection, 'host' | 'port'>) =>
  connection.port ? `${connection.host}:${connection.port}` : connection.host;

const basename = (path: string) => path.split('/').filter(Boolean).at(-1) ?? '';

function candidateDetail(host: SshConfigHost): string {
  const target = host.hostName ? `${host.user ? `${host.user}@` : ''}${host.hostName}` : '';
  return `${target}${host.port ? `:${host.port}` : ''}` || 'ssh config';
}

const noCandidates: SshConfigHost[] = [];

export function NewRemoteProjectDialog({
  open,
  onClose,
  onImported,
  initialConnectionId,
}: {
  open: boolean;
  onClose: () => void;
  onImported: (projectId: string) => void;
  initialConnectionId?: string;
}) {
  const [importing, setImporting] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value && !importing) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        onInteractOutside={(event) => {
          if ((event.target as Element | null)?.closest('[data-toast-host]'))
            event.preventDefault();
        }}
        className="grid max-h-dialog max-w-xl grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-4 overflow-hidden p-5"
      >
        <NewRemoteProjectPanel
          importing={importing}
          initialConnectionId={initialConnectionId}
          onClose={onClose}
          onImported={onImported}
          onImportingChange={setImporting}
        />
      </DialogContent>
    </Dialog>
  );
}

function NewRemoteProjectPanel({
  importing,
  initialConnectionId,
  onClose,
  onImported,
  onImportingChange,
}: {
  importing: boolean;
  initialConnectionId?: string;
  onClose: () => void;
  onImported: (projectId: string) => void;
  onImportingChange: (importing: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const connections = useQuery(remoteConnectionsQuery).data ?? null;
  const candidates = useQuery(sshConfigHostsQuery).data ?? noCandidates;
  const channels = useRemoteChannels();
  const homes = useRemoteState((state) => state.homes);
  const log = useRemoteState((state) => state.setupLog);
  const lastDirectory = usePreferences((state) => state.remoteLastDirectory);
  const projects = useWorkspaceStore((state) => state.workspace.entries);

  const [mode, setMode] = useState<Mode>({ kind: 'browse' });
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [typedName, setTypedName] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const preferred =
    connections?.find((item) => item.id === initialConnectionId) ??
    connections?.find((item) => lastDirectory[item.host]) ??
    connections?.[0];
  const connectionId = chosenId ?? preferred?.id ?? null;
  const connection = connections?.find((item) => item.id === connectionId) ?? null;
  const destination = connection?.host ?? '';
  const home = connection ? (homes[destination] ?? null) : null;
  const path = connection ? (lastDirectory[destination] ?? home) : null;
  const target = selected ?? path;
  const name = typedName ?? (target ? basename(target) || target : '');

  const prepare = useQuery({
    enabled: mode.kind === 'browse',
    staleTime: 0,
    queryKey: [
      'remotes',
      'prepare',
      connection?.id,
      connection?.rememberPassword,
      connection?.host,
      connection?.port,
      connection?.keyPath,
    ],
    queryFn: connection
      ? async () => {
          useRemoteState.getState().clearSetupLog();
          const result = await remotesClient.prepare(draftOf(connection));
          if (result.ok && result.home)
            useRemoteState.getState().setHome(connection.host, result.home);
          return result;
        }
      : skipToken,
    gcTime: 0,
  });
  const justSaved = mode.kind === 'browse' && mode.savedId === connectionId;
  const warm = !justSaved && channels[destination]?.state === 'ready' && home !== null;
  const connecting = prepare.isFetching && !warm;
  const failure = prepare.isFetching
    ? null
    : prepare.isError
      ? errorMessage(prepare.error)
      : prepare.data && !prepare.data.ok
        ? prepare.data.message
        : null;

  const choose = (next: RemoteConnection) => {
    setChosenId(next.id);
    setSelected(null);
    setError(null);
  };

  const chooseValue = (value: string) => {
    if (value === NEW_CONNECTION) {
      setMode({ kind: 'form' });
      return;
    }
    if (value.startsWith('config:')) {
      const alias = value.slice('config:'.length);
      if (!window.nisyro) return;
      void remotesClient
        .save({ label: alias, host: alias, port: null, keyPath: null })
        .then(async (saved) => {
          await refreshRemoteConnections(queryClient);
          choose(saved);
        })
        .catch((cause: unknown) => setError(errorMessage(cause)));
      return;
    }
    const next = connections?.find((item) => item.id === value);
    if (next) choose(next);
  };

  const rememberDirectory = (destination: string, path: string) => {
    const { remoteLastDirectory, setPreference } = usePreferences.getState();
    setPreference('remoteLastDirectory', { ...remoteLastDirectory, [destination]: path });
  };

  const navigate = (next: string) => {
    setSelected(null);
    rememberDirectory(destination, next);
  };

  const recent = projects
    .filter((entry) => entry.kind === 'project' && entry.remoteId === connectionId && entry.path)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .map((entry) => entry.path!)
    .slice(0, 5);

  const importProject = async () => {
    if (!window.nisyro || !connectionId || !target || importing) return;
    onImportingChange(true);
    setError(null);
    const projectName = name.trim() || undefined;
    const rememberedPath = path ?? target;
    try {
      const created = await remotesClient.importProject({
        remoteId: connectionId,
        path: target,
        name: projectName,
      });
      rememberDirectory(destination, rememberedPath);
      await useWorkspaceStore.getState().refresh();
      onImported(created.id);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    onImportingChange(false);
  };

  const ready = Boolean(connection) && !connecting && !failure && path !== null;
  const existing = recent.includes(target ?? '');

  return (
    <>
      <DialogTitle>
        {mode.kind === 'form' ? t('shell.remote_connection') : t('shell.new_remote_project')}
      </DialogTitle>

      {mode.kind === 'form' ? (
        <ConnectionForm
          connection={mode.connection}
          initial={mode.initial}
          onBack={() => setMode({ kind: 'browse' })}
          onOpenProject={(id) => useNavigationStore.getState().openProject(id)}
          projects={projectsOfConnection(projects, mode.connection?.id)}
          onProjectsRemoved={forgetRemoteProjects}
          onRemoved={(id) => {
            setMode({ kind: 'browse' });
            if (id === connectionId) setChosenId(id);
          }}
          onSaved={(saved) => {
            setMode({ kind: 'browse', savedId: saved.id });
            choose(saved);
          }}
        />
      ) : (
        <form
          className="grid min-h-0 grid-cols-1 grid-rows-[auto_auto_minmax(0,1fr)_auto] gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void importProject();
          }}
        >
          <Field label={t('shell.project_name')}>
            <Input
              aria-label={t('shell.project_name')}
              autoComplete="off"
              onChange={(event) => setTypedName(event.target.value)}
              placeholder={t('shell.use_folder_name_by')}
              value={name}
            />
          </Field>

          <div className="grid grid-cols-1 gap-2 text-ui-body">
            {t('shell.server')}
            <div className="flex items-center gap-2">
              <Select onValueChange={chooseValue} value={connectionId ?? ''}>
                <SelectTrigger aria-label={t('shell.server')} className="flex-1 shadow-hairline">
                  <SelectValue placeholder={t('shell.choose_a_server')} />
                </SelectTrigger>
                <SelectContent>
                  {(connections ?? []).map((item) => {
                    const dot = channelDot(channels[item.host]);
                    const destination = destinationOf(item);
                    const showLabel = item.label !== item.host && item.label !== destination;
                    return (
                      <SelectItem key={item.id} value={item.id}>
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            aria-label={dot.label}
                            className={cn('size-1.5 shrink-0 rounded-full', dot.className)}
                          />
                          <span className="truncate">{showLabel ? item.label : destination}</span>
                          {showLabel && (
                            <span className="truncate font-normal text-ink-2">{destination}</span>
                          )}
                        </span>
                      </SelectItem>
                    );
                  })}
                  {candidates.length > 0 && (
                    <p className="px-2 pt-2 pb-1 text-ui-subhead text-ink-2">
                      {t('shell.from_ssh_config')}
                    </p>
                  )}
                  {candidates.map((host) => (
                    <SelectItem key={host.alias} value={configValue(host.alias)}>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="size-1.5 shrink-0 rounded-full border border-line-strong" />
                        <span className="truncate">{host.alias}</span>
                        <span className="truncate font-normal text-ink-2">
                          {candidateDetail(host)}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                  <SelectItem value={NEW_CONNECTION}>
                    <span className="flex items-center gap-2">
                      <Plus className="size-4" />
                      {t('shell.new_connection_2')}
                    </span>
                  </SelectItem>
                </SelectContent>
              </Select>
              <Button
                aria-label={t('shell.edit_connection')}
                disabled={!connection}
                onClick={() => connection && setMode({ kind: 'form', connection })}
                size="icon"
                title={t('shell.edit_connection')}
                type="button"
                variant="ghost"
              >
                <Settings2 />
              </Button>
            </div>
          </div>

          <div className="grid min-h-0 grid-cols-1 content-start gap-3">
            {connections !== null && connections.length === 0 && candidates.length === 0 && (
              <div className="grid gap-2 rounded-card border border-dashed border-line px-4 py-6 text-center">
                <p className="text-ui-body text-ink-2">{t('shell.no_servers_available_yet')}</p>
                <p className="text-ui-subhead text-ink-2">{t('shell.create_an_ssh_connection')}</p>
                <Button
                  className="mx-auto mt-1"
                  onClick={() => setMode({ kind: 'form' })}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  <Plus />
                  {t('shell.new_connection')}
                </Button>
              </div>
            )}
            {connection && (connecting || failure) && (
              <SetupProgress
                failure={failure}
                log={log}
                onEdit={() => setMode({ kind: 'form', connection })}
                onRetry={() => void prepare.refetch()}
                running={connecting}
              />
            )}
            {connection && ready && (
              <DirectoryBrowser
                draft={draftOf(connection)}
                home={home}
                onNavigate={navigate}
                onSelect={setSelected}
                path={path}
                recent={recent}
                selected={selected}
              />
            )}
          </div>

          <div className="grid grid-cols-1 gap-2">
            {error && <ErrorText>{error}</ErrorText>}
            <div className="flex items-center justify-between gap-3">
              <div className="grid min-w-0 gap-0.5">
                {target && (
                  <>
                    <span className="truncate text-ui-subhead text-ink-2">
                      {t('shell.project_directory')}
                      {existing && t('shell.already_a_project_it')}
                    </span>
                    <code className="truncate font-mono text-ui-callout text-ink" title={target}>
                      {tildePath(target, home)}
                    </code>
                  </>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button disabled={importing} onClick={onClose} type="button" variant="ghost">
                  {t('shell.cancel')}
                </Button>
                <Button disabled={!ready || !target || importing} type="submit">
                  {importing && <Spinner />}
                  {existing ? t('shell.open_project') : t('shell.add_project')}
                </Button>
              </div>
            </div>
          </div>
        </form>
      )}
    </>
  );
}
