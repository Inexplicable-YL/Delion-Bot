import { t as i18nT } from '../../../core/protocol/i18n';
import { useState, type ComponentType } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowPathIcon,
  ArrowRightStartOnRectangleIcon,
  CloudIcon as Cloud,
  Cog6ToothIcon,
  EllipsisHorizontalIcon,
  FolderPlusIcon,
  PlusIcon as Plus,
  TrashIcon,
} from '@heroicons/react/24/outline';
import type { RemoteConnection } from '../contract';
import { Button } from '../../../ui/Button';
import { cn } from '../../../ui/cn';
import { IconButton } from '../../../ui/IconButton';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  useAfterMenuClose,
} from '../../../ui/DropdownMenu';
import { showToast } from '../../../ui/Toast';
import { errorMessage } from '../../../core/protocol/contract';
import { remotesClient } from './client';
import { remoteAccent } from './remote-color';
import { ConnectionDialog } from './ConnectionDialog';
import { RemoveConnectionDialog, type ConnectionProject } from './ConnectionForm';
import { channelDot, remoteConnectionsQuery, useRemoteChannels } from './remote-state';
import { SectionHeader } from '../../../ui/SectionHeader';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';

type Editing = { connection?: RemoteConnection } | null;

export function RemoteSection({
  NewProjectDialog,
  useProjects,
  onProjectsRemoved,
}: {
  NewProjectDialog: ComponentType<{
    initialConnectionId?: string;
    onClose: () => void;
    onImported: () => void;
    open: boolean;
  }>;
  useProjects: (connectionId: string | undefined) => readonly ConnectionProject[];
  onProjectsRemoved: () => Promise<void> | void;
}) {
  const connections = useQuery(remoteConnectionsQuery).data ?? null;
  const channels = useRemoteChannels();
  const [editing, setEditing] = useState<Editing>(null);
  const [projectFor, setProjectFor] = useState<string | null>(null);
  const [removing, setRemoving] = useState<RemoteConnection | null>(null);
  const projects = useProjects(removing?.id ?? editing?.connection?.id);
  const menu = useAfterMenuClose();

  const newConnection = (
    <Button onClick={() => setEditing({})} size="sm" variant="secondary">
      <Plus />
      {i18nT('remotes.new_connection')}
    </Button>
  );

  return (
    <div className="grid gap-10">
      <SectionHeader title={i18nT('remotes.remote')} />
      {connections !== null && connections.length === 0 && (
        <SettingsGroup>
          <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
            <div className="grid min-w-0 gap-1">
              <span className="text-ui-headline text-ink">
                {i18nT('remotes.no_ssh_connection_yet')}
              </span>
              <span className="text-ui-subhead text-ink-2">
                {i18nT('remotes.click_new_connection_to')}
              </span>
            </div>
            {newConnection}
          </div>
        </SettingsGroup>
      )}
      {connections !== null && connections.length > 0 && (
        <div className="grid min-w-0 gap-3">
          <SettingsGroup>
            {connections.map((connection) => {
              const channel = channels[connection.host];
              const dot = channelDot(channel);
              const active = channel && channel.state !== 'unavailable';
              const more = i18nT('remotes.more_actions', { value0: connection.label });
              const target = `${connection.host}${connection.port === null ? '' : `:${connection.port}`}`;
              return (
                <SettingRow
                  description={
                    <span className="block truncate" title={target}>
                      {target} ·{' '}
                      {connection.keyPath ??
                        i18nT(
                          connection.rememberPassword === undefined
                            ? 'remotes.ssh_default'
                            : 'remotes.auth_password',
                        )}
                    </span>
                  }
                  key={connection.id}
                  leading={
                    <span
                      aria-hidden="true"
                      className="grid size-8 shrink-0 place-items-center rounded-chip"
                      style={{ background: remoteAccent(connection.id, 'bg') }}
                    >
                      <Cloud
                        className="size-4"

                        style={{ color: remoteAccent(connection.id, 'text') }}
                      />
                    </span>
                  }
                  settingId={`remote-${connection.id}`}
                  title={
                    <span className="flex items-center gap-2">
                      <span
                        role="img"
                        aria-label={dot.label}
                        title={dot.label}
                        className={cn('size-2 shrink-0 rounded-full', dot.className)}
                      />
                      <span className="truncate" title={connection.label}>
                        {connection.label}
                      </span>
                    </span>
                  }
                >
                  <div className="flex items-center gap-2">
                    <IconButton
                      aria-label={i18nT('remotes.new_project')}
                      title={i18nT('remotes.new_project')}
                      onClick={() => setProjectFor(connection.id)}
                    >
                      <FolderPlusIcon />
                    </IconButton>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <IconButton aria-label={more} title={more}>
                          <EllipsisHorizontalIcon />
                        </IconButton>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" onCloseAutoFocus={menu.onCloseAutoFocus}>
                        <DropdownMenuItem
                          onSelect={() => menu.defer(() => setEditing({ connection }))}
                        >
                          <Cog6ToothIcon />
                          {i18nT('remotes.settings')}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            const request = active
                              ? remotesClient.disconnect(connection.id)
                              : remotesClient.retry(connection.id);
                            void request.catch((cause: unknown) => {
                              showToast({ variant: 'error', title: errorMessage(cause) });
                            });
                          }}
                        >
                          {active ? <ArrowRightStartOnRectangleIcon /> : <ArrowPathIcon />}
                          {i18nT(active ? 'remotes.sign_out' : 'remotes.reconnect')}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => menu.defer(() => setRemoving(connection))}
                        >
                          <TrashIcon />
                          {i18nT('remotes.delete')}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </SettingRow>
              );
            })}
          </SettingsGroup>
          <div className="flex justify-end">{newConnection}</div>
        </div>
      )}
      {editing && (
        <ConnectionDialog
          connection={editing.connection}
          onClose={() => setEditing(null)}
          onProjectsRemoved={onProjectsRemoved}
          projects={projects}
        />
      )}
      {removing && (
        <RemoveConnectionDialog
          connection={removing}
          projectCount={projects.length}
          onClose={() => setRemoving(null)}
          onRemoved={() => setRemoving(null)}
          onProjectsRemoved={onProjectsRemoved}
        />
      )}
      <NewProjectDialog
        initialConnectionId={projectFor ?? undefined}
        onClose={() => setProjectFor(null)}
        onImported={() => setProjectFor(null)}
        open={projectFor !== null}
      />
    </div>
  );
}
