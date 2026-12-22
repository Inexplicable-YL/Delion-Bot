import { t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowPathIcon as RefreshCw,
  ArrowTopRightOnSquareIcon as ExternalLink,
  GlobeAltIcon as Globe,
  StopIcon as Square,
} from '@heroicons/react/24/outline';
import { IconButton } from '../../../ui/IconButton';
import { Button } from '../../../ui/Button';
import { remotesClient } from './client';
import { ErrorText } from '../../../ui/Alert';
import { Spinner } from '../../../ui/Spinner';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogClose,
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
  const rows =
    state?.ports.map(({ port, process }) => ({
      port,
      process,
      listening: true,
      tunnel: state.tunnels.find((item) => item.remotePort === port),
    })) ?? [];
  for (const tunnel of state?.tunnels ?? []) {
    if (!rows.some((entry) => entry.port === tunnel.remotePort)) {
      rows.push({
        port: tunnel.remotePort,
        process: i18nT('remotes.the_process_has_exited'),
        listening: false,
        tunnel,
      });
    }
  }
  const working = ports.isFetching;
  const [pending, setPending] = useState<{ port: number; action: 'open' | 'stop' } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const error = actionError ?? (ports.error ? errorMessage(ports.error) : null);

  const reload = async () => {
    setActionError(null);
    await queryClient.invalidateQueries({ queryKey: ['workspace', 'remote-ports', projectId] });
  };

  const updatePort = async (port: number, action: 'open' | 'stop') => {
    if (!window.nisyro || pending) return;
    setPending({ port, action });
    setActionError(null);
    try {
      if (action === 'open') await remotesClient.openPort({ projectId, port });
      else await remotesClient.closePort({ projectId, port });
      await reload();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setPending(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value && !pending) onClose();
      }}
    >
      <DialogContent size="lg" className="grid max-h-dialog grid-cols-1 gap-4 overflow-hidden p-5">
        <div>
          <DialogHeader>
            <DialogTitle>{i18nT('remotes.remote_port')}</DialogTitle>
            <div className="flex items-center gap-1">
              <IconButton
                size="sm"
                aria-label={i18nT('remotes.refresh')}
                title={i18nT('remotes.refresh')}
                disabled={working || Boolean(pending)}
                onClick={() => void reload()}
              >
                {working && state ? <Spinner size="sm" /> : <RefreshCw />}
              </IconButton>
              <DialogClose disabled={Boolean(pending)} />
            </div>
          </DialogHeader>
          <DialogDescription>{i18nT('remotes.the_port_being_monitored')}</DialogDescription>
        </div>
        {rows.length > 0 ? (
          <ul
            className="max-h-80 min-h-0 divide-y divide-line overflow-y-auto rounded-card border border-line"
            aria-busy={working}
          >
            {rows.map((entry) => {
              const { tunnel } = entry;
              const busy = pending?.port === entry.port;
              return (
                <li
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5"
                  key={entry.port}
                >
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 font-mono text-ui-body tabular-nums">
                        :{entry.port}
                      </span>
                      <span className="truncate text-ui-callout text-ink-2" title={entry.process}>
                        {entry.process || i18nT('remotes.unknown_process')}
                      </span>
                    </div>
                    {tunnel && (
                      <button
                        type="button"
                        className="flex w-fit max-w-full items-center gap-1 text-ui-callout text-accent-ink enabled:hover:underline disabled:text-ink-2"
                        disabled={!entry.listening || Boolean(pending)}
                        onClick={() => void updatePort(entry.port, 'open')}
                      >
                        <span className="truncate font-mono tabular-nums">
                          127.0.0.1:{tunnel.localPort}
                        </span>
                        {busy && pending.action === 'open' ? (
                          <Spinner size="sm" />
                        ) : (
                          <ExternalLink className="size-3.5 shrink-0" />
                        )}
                      </button>
                    )}
                  </div>
                  {tunnel ? (
                    <Button
                      disabled={Boolean(pending)}
                      onClick={() => void updatePort(entry.port, 'stop')}
                      size="sm"
                      variant="ghost"
                    >
                      {busy && pending.action === 'stop' ? <Spinner /> : <Square />}
                      {i18nT('remotes.stop')}
                    </Button>
                  ) : (
                    <Button
                      disabled={Boolean(pending)}
                      onClick={() => void updatePort(entry.port, 'open')}
                      size="sm"
                      variant="secondary"
                    >
                      {busy ? <Spinner /> : <ExternalLink />}
                      {i18nT('remotes.open')}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          !error && (
            <div
              className="grid justify-items-center gap-2 py-6 text-ui-callout text-ink-2"
              role="status"
            >
              {working ? <Spinner /> : <Globe className="size-6" />}
              {working
                ? i18nT('remotes.reading_remote_port')
                : i18nT('remotes.the_listening_port_was')}
            </div>
          )
        )}
        {error && <ErrorText>{error}</ErrorText>}
      </DialogContent>
    </Dialog>
  );
}
