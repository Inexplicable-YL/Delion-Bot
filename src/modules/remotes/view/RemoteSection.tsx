import { t as i18nT } from '../../../core/protocol/i18n';
import { useState, type ComponentType } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CloudIcon as Cloud, PlusIcon as Plus } from '@heroicons/react/24/outline';
import type { RemoteConnection } from '../contract';
import { Button } from '../../../ui/Button';
import { cn } from '../../../ui/cn';
import { remoteAccent } from './remote-color';
import { ConnectionDialog } from './ConnectionDialog';
import type { ConnectionProject } from './ConnectionForm';
import { channelDot, remoteConnectionsQuery, useRemoteChannels } from './remote-state';
import { SectionHeader } from '../../../ui/SectionHeader';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';

type Editing = { connection?: RemoteConnection } | null;

export function RemoteSection({
  NewProjectDialog,
  onOpenProject,
  useProjects,
  onProjectsRemoved,
}: {
  NewProjectDialog: ComponentType<{
    initialConnectionId?: string;
    onClose: () => void;
    onImported: () => void;
    open: boolean;
  }>;
  onOpenProject: (projectId: string) => void;
  useProjects: (connectionId: string | undefined) => readonly ConnectionProject[];
  onProjectsRemoved: () => Promise<void> | void;
}) {
  const connections = useQuery(remoteConnectionsQuery).data ?? null;
  const channels = useRemoteChannels();
  const [editing, setEditing] = useState<Editing>(null);
  const [projectFor, setProjectFor] = useState<string | null>(null);
  const projects = useProjects(editing?.connection?.id);

  const newConnection = (
    <Button onClick={() => setEditing({})} size="sm" variant="secondary">
      <Plus />
      {i18nT('remotes.new_connection')}
    </Button>
  );

  return (
    <div className="grid gap-10">
      <SectionHeader
        action={connections !== null && connections.length > 0 ? newConnection : undefined}
        title={i18nT('remotes.remote')}
      />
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
        <SettingsGroup>
          {connections.map((connection) => {
            const channel = channels[connection.host];
            const dot = channelDot(channel);
            const target = `${connection.host}${connection.port === null ? '' : `:${connection.port}`}`;
            return (
              <SettingRow
                description={
                  <>
                    <span className="block truncate" title={target}>
                      {target} ·{' '}
                      {connection.keyPath ??
                        i18nT(
                          connection.rememberPassword === undefined
                            ? 'remotes.ssh_default'
                            : 'remotes.auth_password',
                        )}
                    </span>
                    {channel?.state === 'unavailable' && (
                      <span className="block wrap-anywhere text-danger" role="alert">
                        {channel.reason}
                      </span>
                    )}
                  </>
                }
                key={connection.id}
                leading={
                  <span
                    aria-hidden="true"
                    className="grid size-8 shrink-0 place-items-center rounded-card"
                    style={{ background: remoteAccent(connection.id, 'bg') }}
                  >
                    <Cloud
                      className="size-4"

                      style={{ color: remoteAccent(connection.id, 'text') }}
                    />
                  </span>
                }
                settingId={`remote-${connection.id}`}
                title={connection.label}
              >
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <span className="flex items-center gap-1.5 text-ui-subhead text-ink-2">
                    <span
                      aria-hidden="true"
                      className={cn('size-1.5 shrink-0 rounded-full', dot.className)}
                    />
                    {dot.label}
                  </span>
                  <Button
                    onClick={() => setProjectFor(connection.id)}
                    size="sm"
                    variant="secondary"
                  >
                    {i18nT('remotes.new_project')}
                  </Button>
                  <Button
                    className="text-ink-2 hover:text-ink"
                    onClick={() => setEditing({ connection })}
                    size="sm"
                    variant="ghost"
                  >
                    {i18nT('remotes.edit')}
                  </Button>
                </div>
              </SettingRow>
            );
          })}
        </SettingsGroup>
      )}
      {editing && (
        <ConnectionDialog
          connection={editing.connection}
          onClose={() => setEditing(null)}
          onOpenProject={onOpenProject}
          onProjectsRemoved={onProjectsRemoved}
          projects={projects}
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
