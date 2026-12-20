import type { WorkspaceEntry } from '../../../modules/workspace/contract';
import type { RemoteConnection } from '../../../modules/remotes/contract';
import type { RemoteActivity } from '../../../modules/remotes/view';
import { remoteDestination } from '../../../modules/remotes/view';
import { t } from '../../../core/protocol/i18n';

export function RemoteConnectionTip({
  project,
  connection,
  activity,
}: {
  project: WorkspaceEntry;
  connection?: RemoteConnection;
  activity?: RemoteActivity;
}) {
  return (
    <div className="grid gap-0.5 text-left font-normal">
      <span className="font-medium">{project.name}</span>
      <span>
        {remoteDestination(connection) ?? t('shell.remote_project')}
        {project.path ? ` · ${project.path}` : ''}
      </span>
      {activity?.phase === 'connecting' && <span>{t('shell.connecting')}</span>}

      {activity?.phase === 'failed' && <span>{activity.reason}</span>}
    </div>
  );
}
