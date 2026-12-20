import { t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowPathIcon as RefreshCw,
  ArrowTopRightOnSquareIcon as ExternalLink,
  GlobeAltIcon as Globe,
  StopIcon as Square,
} from '@heroicons/react/24/outline';
import { Button } from '../../../ui/Button';
import { remotesClient } from './client';
import { ErrorText } from '../../../ui/Alert';
import { Spinner } from '../../../ui/Spinner';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '../../../ui/Dialog';
import { errorMessage } from '../../../core/protocol/contract';

export function RemotePortsDialog({
  projectId,
  open,
  onClose,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const ports = useQuery({
    queryKey: ['workspace', 'remote-ports', projectId],
    queryFn: () => remotesClient.ports(projectId),
    enabled: open && Boolean(window.nisyro),
    gcTime: 0,
  });
  const state = ports.data ?? null;
  const working = ports.isFetching;
  const [busyPort, setBusyPort] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const error = actionError ?? (ports.error ? errorMessage(ports.error) : null);

  const reload = async () => {
    setActionError(null);
    await queryClient.invalidateQueries({ queryKey: ['workspace', 'remote-ports', projectId] });
  };

  const openPort = async (port: number) => {
    if (!window.nisyro || busyPort !== null) return;
    setBusyPort(port);
    try {
      await remotesClient.openPort({ projectId, port });
      await reload();
    } catch (cause) {
      setActionError(errorMessage(cause));
    }
    setBusyPort(null);
  };

  const stopPort = async (port: number) => {
    if (!window.nisyro || busyPort !== null) return;
    setBusyPort(port);
    try {
      await remotesClient.closePort({ projectId, port });
      await reload();
    } catch (cause) {
      setActionError(errorMessage(cause));
    }
    setBusyPort(null);
  };

  const tunnelOf = (port: number) => state?.tunnels.find((tunnel) => tunnel.remotePort === port);

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value && busyPort === null) onClose();
      }}
    >
      <DialogContent className="p-5">
        <div className="grid gap-1">
          <DialogTitle className="text-ui-body">{i18nT('remotes.remote_port')}</DialogTitle>
          <DialogDescription>{i18nT('remotes.the_port_being_monitored')}</DialogDescription>
        </div>
        <div className="mt-4 grid max-h-80 min-h-0 content-start gap-0.5 overflow-y-auto">
          {state === null && !error ? (
            <p className="flex items-center gap-2 py-4 text-ui-subhead text-ink-2" role="status">
              <Spinner size="sm" />
              {i18nT('remotes.reading_remote_port')}
            </p>
          ) : (
            state?.ports.map((entry) => {
              const tunnel = tunnelOf(entry.port);
              return (
                <div
                  className="flex min-w-0 items-center gap-2.5 rounded-control px-2 py-1.5 text-ui-body transition-colors duration-base hover:bg-hover"
                  key={entry.port}
                >
                  <Globe className="size-4 shrink-0 text-ink-2" />
                  <span className="min-w-0 flex-1 truncate text-ink-2" title={entry.process}>
                    {entry.process || i18nT('remotes.unknown_process')}
                  </span>
                  <span className="shrink-0 font-mono text-ui-subhead text-ink-2 tabular-nums">
                    :{entry.port}
                  </span>
                  {tunnel ? (
                    <>
                      <span className="shrink-0 font-mono text-ui-subhead text-success tabular-nums">
                        → 127.0.0.1:{tunnel.localPort}
                      </span>
                      <Button
                        disabled={busyPort !== null}
                        onClick={() => void stopPort(entry.port)}
                        size="sm"
                        variant="ghost"
                      >
                        {busyPort === entry.port ? <Spinner /> : <Square />}
                        {i18nT('remotes.stop')}
                      </Button>
                    </>
                  ) : (
                    <Button
                      disabled={busyPort !== null}
                      onClick={() => void openPort(entry.port)}
                      size="sm"
                      variant="secondary"
                    >
                      {busyPort === entry.port ? <Spinner /> : <ExternalLink />}
                      {i18nT('remotes.open')}
                    </Button>
                  )}
                </div>
              );
            })
          )}
          {state && state.ports.length === 0 && state.tunnels.length === 0 && (
            <p className="px-2 py-4 text-ui-subhead text-ink-2">
              {i18nT('remotes.the_listening_port_was')}
            </p>
          )}
          {state?.tunnels
            .filter((tunnel) => !state.ports.some((entry) => entry.port === tunnel.remotePort))
            .map((tunnel) => (
              <div
                className="flex min-w-0 items-center gap-2.5 rounded-control px-2 py-1.5 text-ui-body transition-colors duration-base hover:bg-hover"
                key={`t-${tunnel.remotePort}`}
              >
                <Globe className="size-4 shrink-0 text-ink-2" />
                <span className="min-w-0 flex-1 truncate text-ink-2">
                  {i18nT('remotes.port')}
                  {tunnel.remotePort}
                  {i18nT('remotes.the_process_has_exited')}
                </span>
                <span className="shrink-0 font-mono text-ui-subhead text-success tabular-nums">
                  → 127.0.0.1:{tunnel.localPort}
                </span>
                <Button
                  disabled={busyPort !== null}
                  onClick={() => void stopPort(tunnel.remotePort)}
                  size="sm"
                  variant="ghost"
                >
                  {busyPort === tunnel.remotePort ? <Spinner /> : <Square />}
                  {i18nT('remotes.stop')}
                </Button>
              </div>
            ))}
        </div>
        {error && <ErrorText className="mt-3">{error}</ErrorText>}
        <DialogFooter>
          <Button disabled={working} onClick={() => void reload()} size="sm" variant="ghost">
            {working ? <Spinner /> : <RefreshCw />}
            {i18nT('remotes.refresh')}
          </Button>
          <Button disabled={busyPort !== null} onClick={onClose} size="sm" variant="secondary">
            {i18nT('remotes.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
