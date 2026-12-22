import { t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudIcon as Cloud, PlusIcon as Plus } from '@heroicons/react/24/outline';
import type { RemoteConnection, SshConfigHost } from '../contract';
import { Button } from '../../../ui/Button';
import { cn } from '../../../ui/cn';
import { ErrorText } from '../../../ui/Alert';
import { showToast } from '../../../ui/Toast';
import { Spinner } from '../../../ui/Spinner';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../ui/Dialog';
import { errorMessage } from '../../../core/protocol/contract';
import { ConnectionForm, type ConnectionProject } from './ConnectionForm';
import { remotesClient } from './client';
import { refreshRemoteConnections, sshConfigHostsQuery } from './remote-state';

function candidateDetail(host: SshConfigHost): string {
  const target = host.hostName ? `${host.user ? `${host.user}@` : ''}${host.hostName}` : '';
  return `${target}${host.port ? `:${host.port}` : ''}` || 'ssh config';
}

export function ConnectionDialog({
  connection,
  onClose,
  projects,
  onProjectsRemoved,
}: {
  connection?: RemoteConnection;
  onClose: () => void;
  projects: readonly ConnectionProject[];
  onProjectsRemoved: () => Promise<void> | void;
}) {
  const queryClient = useQueryClient();
  const [panel, setPanel] = useState<'picker' | 'form'>(connection ? 'form' : 'picker');
  const candidates = useQuery({ ...sshConfigHostsQuery, enabled: panel === 'picker' }).data ?? null;
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chosen = candidates?.find((host) => host.alias === selected) ?? candidates?.[0] ?? null;

  const connectSaved = (saved: RemoteConnection) => {
    void remotesClient.retry(saved.id).catch((cause: unknown) => {
      showToast({ variant: 'error', title: errorMessage(cause) });
    });
    onClose();
  };

  const addChosen = async () => {
    if (!window.nisyro || !chosen || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await remotesClient.save({
        label: chosen.alias,
        host: chosen.alias,
        port: null,
        keyPath: null,
      });
      await refreshRemoteConnections(queryClient);
      connectSaved(saved);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      {panel === 'picker' ? (
        <DialogContent className="grid max-h-dialog max-w-lg grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] gap-4 overflow-hidden p-5">
          <div className="grid gap-1">
            <DialogHeader>
              <DialogTitle>{i18nT('remotes.new_connection')}</DialogTitle>
              <DialogClose disabled={busy} />
            </DialogHeader>
            <DialogDescription>{i18nT('remotes.detected_ssh_hosts')}</DialogDescription>
          </div>
          <div className="grid max-h-80 min-h-0 content-start gap-2 overflow-y-auto">
            {candidates === null ? (
              <p
                className="flex items-center gap-2 px-1 py-4 text-ui-subhead text-ink-2"
                role="status"
              >
                <Spinner size="sm" />
                {i18nT('remotes.reading_ssh_config')}
              </p>
            ) : candidates.length === 0 ? (
              <p className="rounded-card border border-dashed border-line px-4 py-6 text-center text-ui-body text-ink-2">
                {i18nT('remotes.no_ssh_hosts_detected')}
              </p>
            ) : (
              candidates.map((host) => {
                const active = host.alias === chosen?.alias;
                return (
                  <button
                    aria-pressed={active}
                    className={cn(
                      'flex w-full items-center gap-3 rounded-card border px-3.5 py-3 text-left transition-colors duration-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink',
                      active ? 'border-accent-ink bg-field' : 'border-line hover:bg-hover',
                    )}
                    key={host.alias}
                    onClick={() => {
                      setSelected(host.alias);
                      setError(null);
                    }}
                    type="button"
                  >
                    <Cloud className="size-5 shrink-0 text-ink-2" />
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="truncate text-ui-body font-medium text-ink">
                        {host.alias}
                      </span>
                      <span className="truncate text-ui-subhead text-ink-2">
                        {candidateDetail(host)}
                      </span>
                    </span>
                    <span
                      aria-hidden="true"
                      className={cn(
                        'grid size-4 shrink-0 place-items-center rounded-full border',
                        active ? 'border-accent-ink' : 'border-line-strong',
                      )}
                    >
                      {active && <span className="size-2 rounded-full bg-accent-ink" />}
                    </span>
                  </button>
                );
              })
            )}
          </div>
          <div className="grid gap-4">
            {error && <ErrorText>{error}</ErrorText>}
            <DialogFooter className="mt-0 items-center justify-between">
              <Button onClick={() => setPanel('form')} size="sm" variant="ghost">
                <Plus />
                {i18nT('remotes.manual_add')}
              </Button>
              <div className="flex items-center gap-2">
                <Button disabled={busy} onClick={onClose} size="sm" variant="secondary">
                  {i18nT('remotes.cancel')}
                </Button>
                <Button disabled={!chosen || busy} onClick={() => void addChosen()} size="sm">
                  {busy && <Spinner />}
                  {i18nT('remotes.add')}
                </Button>
              </div>
            </DialogFooter>
          </div>
        </DialogContent>
      ) : (
        <DialogContent
          aria-describedby={undefined}
          className="grid max-h-dialog max-w-lg grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-4 overflow-hidden p-5"
        >
          <DialogHeader>
            <DialogTitle>
              {connection ? i18nT('remotes.edit_connection') : i18nT('remotes.new_connection')}
            </DialogTitle>
            <DialogClose />
          </DialogHeader>
          <ConnectionForm
            connection={connection}
            onBack={onClose}
            onProjectsRemoved={onProjectsRemoved}
            onRemoved={onClose}
            onSaved={connectSaved}
            projects={projects}
            showBack={false}
          />
        </DialogContent>
      )}
    </Dialog>
  );
}
