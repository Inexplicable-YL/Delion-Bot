import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArchiveBoxIcon as Archive,
  ArrowDownTrayIcon as Download,
  ArrowTopRightOnSquareIcon as OpenTab,
  BookmarkIcon as Pin,
  BookmarkSlashIcon as PinOff,
  CloudIcon as Cloud,
  EllipsisHorizontalIcon as MoreHorizontal,
  FolderIcon as Folder,
  MinusCircleIcon as RemoveFromProject,
  PencilIcon as Pencil,
  Square2StackIcon as Copy,
} from '@heroicons/react/24/outline';
import { errorMessage } from '../../../core/protocol/contract';
import { exportSessionArchive, renameSession, updateSession } from '../../../modules/chat/view';
import { useWorkspaceStore } from '../../../modules/workspace/view';
import { Button } from '../../../ui/Button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '../../../ui/Dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { IconButton } from '../../../ui/IconButton';
import { Input } from '../../../ui/Input';
import { showToast } from '../../../ui/Toast';
import type { NavSessionSummary } from './SessionRow';
import { useNavigationStore } from './view';
import { t } from '../../../core/protocol/i18n';

export function SessionMenu({
  session,
  title,
  projectId,
  onMove,
  onDelete,
}: {
  session: NavSessionSummary;
  title: string;
  projectId: string | null;
  onMove: (sessionId: string, projectId: string | null) => void;
  onDelete?: (id: string) => void | Promise<void>;
}) {
  const queryClient = useQueryClient();
  const refreshArchived = () => queryClient.invalidateQueries({ queryKey: ['chat', 'archived'] });
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');
  const run = async (failure: string, action: () => unknown) => {
    try {
      await action();
    } catch (cause) {
      showToast({ variant: 'error', title: failure, description: errorMessage(cause) });
    }
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            size="sm"
            aria-label={t('shell.chat_menu_for', { title })}
            title={t('shell.chat_menu')}
          >
            <MoreHorizontal />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="right" className="min-w-48">
          <DropdownMenuItem
            onSelect={() =>
              void run(t('shell.couldn_t_export_chat'), () => exportSessionArchive(session.id))
            }
          >
            <Download />
            {t('shell.export_chat')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              void run(t('shell.couldn_t_update_chat'), () =>
                updateSession(session.id, { pinned: !session.pinned }),
              )
            }
          >
            {session.pinned ? <PinOff /> : <Pin />}
            {session.pinned ? t('shell.unpin_2') : t('shell.pin_2')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setDraft(session.title);
              setRenaming(true);
            }}
          >
            <Pencil />
            {t('shell.rename')}
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Folder />
              {projectId === null ? t('shell.add_to_project') : t('shell.move_to_project')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-40 max-w-64">
              <MoveTargets
                currentProjectId={projectId}
                onSelect={(target) => onMove(session.id, target)}
              />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {projectId !== null && (
            <DropdownMenuItem onSelect={() => onMove(session.id, null)}>
              <RemoveFromProject />
              {t('shell.remove_from_project')}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() =>
              void run(t('shell.copy_failed'), async () => {
                await navigator.clipboard.writeText(session.id);
                showToast({ variant: 'success', title: t('shell.chat_id_copied') });
              })
            }
          >
            <Copy />
            {t('shell.copy_chat_id')}
          </DropdownMenuItem>
          {projectId !== null && (
            <DropdownMenuItem
              onSelect={() => useNavigationStore.getState().openChatTab(session.id, projectId)}
            >
              <OpenTab />
              {t('shell.open_in_new_tab')}
            </DropdownMenuItem>
          )}
          {onDelete && (
            <DropdownMenuItem
              variant="destructive"
              onSelect={() =>
                void run(t('shell.couldn_t_archive'), async () => {
                  await onDelete(session.id);
                  await refreshArchived();
                })
              }
            >
              <Archive />
              {t('shell.archive')}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={renaming} onOpenChange={setRenaming}>
        <DialogContent size="sm">
          <DialogTitle>{t('shell.rename_chat')}</DialogTitle>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const next = draft.trim();
              if (!next) return;
              setRenaming(false);
              void run(t('shell.rename_failed'), () => renameSession(session.id, next));
            }}
          >
            <Input
              aria-label={t('shell.chat_title')}
              className="my-4"
              value={draft}
              maxLength={60}
              onChange={(event) => setDraft(event.target.value)}
              autoFocus
            />
            <DialogFooter className="mt-0">
              <Button onClick={() => setRenaming(false)} variant="ghost">
                {t('shell.cancel')}
              </Button>
              <Button type="submit" disabled={!draft.trim()}>
                {t('shell.save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function MoveTargets({
  currentProjectId,
  onSelect,
}: {
  currentProjectId: string | null;
  onSelect: (projectId: string) => void;
}) {
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  const [query, setQuery] = useState('');
  const keyword = query.trim().toLowerCase();
  const matches = entries.filter(
    (entry) => entry.kind === 'project' && entry.name.toLowerCase().includes(keyword),
  );
  return (
    <>
      <Input
        aria-label={t('shell.search_projects')}
        className="h-control-xs px-2 outline-hidden"
        placeholder={t('shell.search_projects_2')}
        value={query}
        variant="ghost"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp', 'Escape'].includes(event.key)) event.stopPropagation();
        }}
      />
      {matches.length > 0 && <DropdownMenuSeparator />}
      {matches.map((project) => {
        const Icon = project.remoteId ? Cloud : Folder;
        return (
          <DropdownMenuItem
            key={project.id}
            disabled={project.id === currentProjectId}
            onSelect={() => onSelect(project.id)}
          >
            <Icon />
            <span className="truncate">{project.name}</span>
          </DropdownMenuItem>
        );
      })}
    </>
  );
}
