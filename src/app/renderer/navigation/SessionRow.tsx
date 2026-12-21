import { HoverCard, HoverCardContent, HoverCardTrigger } from '../../../ui/HoverCard';
import {
  ArchiveBoxIcon as Archive,
  BookmarkIcon as Pin,
  ClockIcon,
  CloudIcon as Cloud,
  FolderIcon as Folder,
  Squares2X2Icon,
} from '@heroicons/react/24/outline';
import type { RunStatus } from '../../../core/protocol/agent';
import { cn } from '../../../ui/cn';
import { IconButton } from '../../../ui/IconButton';
import { useSessionRunStatus } from '../../../modules/chat/view';
import { navSubRow, rowActions, rowStatus } from './nav-styles';
import { SessionMenu } from './SessionMenu';
import { useSessionSchedules } from './use-session-schedules';
import { useSessionSites } from './use-session-sites';
import { useNavigationStore } from './view';
import { archivedSessionDragType, sessionDragType } from './session-dnd';
import { t } from '../../../core/protocol/i18n';

export interface NavSessionSummary {
  id: string;
  title: string;
  updatedAt: string;
  createdAt: string;
  pinned?: boolean;
  archived?: boolean;
}
const rowMarker = 'grid size-control-xs shrink-0 place-items-center';
const badgeVisual: Record<RunStatus, { className: string; label: string }> = {
  running: { className: 'bg-accent animate-pulse', label: 'shell.running' },
  waiting_input: { className: 'bg-warning', label: 'shell.waiting_for_input' },
  completed: { className: 'bg-success', label: 'shell.completed' },
  failed: { className: 'bg-danger', label: 'shell.run_failed' },
  stopped: { className: 'bg-ink-3', label: 'shell.stopped' },
};
export function SessionRow({
  session,
  projectId,
  projectName,
  remoteId = null,
  active = false,
  nested = false,
  onOpen,
  onMove,
  onDelete,
}: {
  session: NavSessionSummary;
  projectId: string | null;
  projectName?: string;
  remoteId?: string | null;
  active?: boolean;
  nested?: boolean;
  onOpen: (id: string) => void;
  onMove: (sessionId: string, projectId: string | null) => void;
  onDelete?: (id: string) => void | Promise<void>;
}) {
  const ProjectIcon = remoteId ? Cloud : Folder;
  const title = session.title || t('shell.new_chat');
  const badge = useSessionRunStatus(session.id);
  const visual = badge === null ? null : badgeVisual[badge];
  const schedules = useSessionSchedules(session.id, !session.archived && !visual);
  const sites = useSessionSites(session.id, !session.archived && !visual);
  const open = () => {
    if (session.archived)
      useNavigationStore.getState().requestChatRestore(session.id, projectId, title);
    else onOpen(session.id);
  };
  return (
    <div
      className={navSubRow(active, nested)}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(sessionDragType, session.id);
        if (session.archived) event.dataTransfer.setData(archivedSessionDragType, title);
        event.dataTransfer.effectAllowed = 'move';
      }}
    >
      <HoverCard>
        <HoverCardTrigger asChild>
          <button
            aria-current={active ? 'page' : undefined}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-chip text-left"
            onClick={open}
            type="button"
          >
            {visual && (
              <span
                role="img"
                aria-label={t(visual.label)}
                className={cn('size-1.5 shrink-0 rounded-full', visual.className)}
              />
            )}
            {!visual && !session.archived && (
              <>
                {sites.length > 0 && (
                  <Squares2X2Icon
                    className="size-4 shrink-0 text-ink-2"
                    role="img"
                    aria-label={t('shell.has_website')}
                  />
                )}
                {schedules.length > 0 && (
                  <ClockIcon
                    className="size-4 shrink-0 text-ink-2"
                    role="img"
                    aria-label={t('shell.has_scheduled_tasks')}
                  />
                )}
              </>
            )}
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-ui-body',
                active && 'font-medium',
                session.archived && !active && 'text-ink-4',
              )}
            >
              {title}
            </span>
          </button>
        </HoverCardTrigger>
        <HoverCardContent align="start" className="max-w-80" side="right" sideOffset={8}>
          <span className="break-words font-medium">{title}</span>
          <span className="flex items-center gap-1.5 text-ink-2">
            <ProjectIcon className="size-3.5" aria-hidden="true" />
            {projectName ?? t('shell.general_chats')}
            {visual && ` · ${t(visual.label)}`}
          </span>
          {!visual && !session.archived && schedules.length > 0 && (
            <ul className="grid gap-1 pt-1 text-ui-caption text-ink-2">
              {schedules.map((task) => (
                <li className="wrap-anywhere" key={task.id}>
                  {task.title}
                </li>
              ))}
            </ul>
          )}
        </HoverCardContent>
      </HoverCard>

      {session.archived ? (
        <IconButton
          aria-label={t('shell.restore', { title })}
          onClick={open}
          size="sm"
          title={t('shell.restore_archived_chat')}
        >
          <Archive aria-hidden="true" className={active ? 'text-ink' : 'text-ink-4'} />
        </IconButton>
      ) : (
        <>
          {session.pinned && (
            <span className={cn(rowMarker, 'text-ink-2', rowStatus)}>
              <Pin className="size-4" role="img" aria-label={t('shell.pinned')} />
            </span>
          )}
          <div className={rowActions}>
            <SessionMenu
              onDelete={onDelete}
              onMove={onMove}
              projectId={projectId}
              session={session}
              title={title}
            />
          </div>
        </>
      )}
    </div>
  );
}
