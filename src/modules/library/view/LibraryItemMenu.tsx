import { t as i18nT } from '../../../core/protocol/i18n';
import {
  ArrowDownTrayIcon,
  ArrowTopRightOnSquareIcon,
  ChatBubbleLeftIcon,
  DocumentTextIcon,
  EllipsisHorizontalIcon,
  FolderOpenIcon,
  PencilIcon,
  StarIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import { errorMessage } from '../../../core/protocol/contract';
import { workspaceClient } from '../../workspace/view';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { IconButton } from '../../../ui/IconButton';
import { showToast } from '../../../ui/Toast';
import type { LibraryItem } from '../contract';

function runFileAction(title: string, action: () => Promise<unknown>) {
  void action().catch((error: unknown) =>
    showToast({ variant: 'error', title, description: errorMessage(error) }),
  );
}

export interface LibraryItemActions {
  open: (item: LibraryItem) => void;
  openChat: (item: LibraryItem) => void;
  toggleFavorite: (item: LibraryItem) => void;
  rename: (item: LibraryItem) => void;
  remove: (item: LibraryItem) => void;
}

export function LibraryItemMenu({
  item,
  favorite,
  actions,
  className,
}: {
  item: LibraryItem;
  favorite: boolean;
  actions: LibraryItemActions;
  className?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          aria-label={i18nT('library.operations_for', { value0: item.name })}
          className={className}
          size="sm"
        >
          <EllipsisHorizontalIcon />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => actions.open(item)}>
          <DocumentTextIcon />
          {i18nT('library.open')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.openChat(item)}>
          <ChatBubbleLeftIcon />
          {i18nT('library.open_the_conversation')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.toggleFavorite(item)}>
          <StarIcon />
          {favorite ? i18nT('library.cancel_favorites') : i18nT('library.collection')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() =>
            runFileAction(i18nT('library.can_t_open_with'), () =>
              workspaceClient.openFile(item.path),
            )
          }
        >
          <ArrowTopRightOnSquareIcon />
          {i18nT('library.open_with_system_app')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            runFileAction(i18nT('library.unable_to_display_file'), () =>
              workspaceClient.openLocal(item.path),
            )
          }
        >
          <FolderOpenIcon />
          {i18nT('library.show_in_file_manager')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            runFileAction(i18nT('library.download_failed'), () =>
              workspaceClient.downloadFile(item.path),
            )
          }
        >
          <ArrowDownTrayIcon />
          {i18nT('library.download')}
        </DropdownMenuItem>
        {item.source === 'share' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => actions.rename(item)}>
              <PencilIcon />
              {i18nT('library.rename')}
            </DropdownMenuItem>
          </>
        )}
        {item.source !== 'reply' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => actions.remove(item)} variant="destructive">
              <TrashIcon />
              {i18nT('library.move_to_trash')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const revealOnHover =
  'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100 max-md:opacity-100';
