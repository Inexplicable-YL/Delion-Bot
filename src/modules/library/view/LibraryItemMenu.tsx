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
        <IconButton aria-label={`${item.name} 的操作`} className={className} size="sm">
          <EllipsisHorizontalIcon />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => actions.open(item)}>
          <DocumentTextIcon />
          打开
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.openChat(item)}>
          <ChatBubbleLeftIcon />
          打开所在对话
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.toggleFavorite(item)}>
          <StarIcon />
          {favorite ? '取消收藏' : '收藏'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() =>
            runFileAction('无法用系统应用打开', () => workspaceClient.openFile(item.path))
          }
        >
          <ArrowTopRightOnSquareIcon />
          用系统应用打开
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => runFileAction('无法显示文件', () => workspaceClient.openLocal(item.path))}
        >
          <FolderOpenIcon />
          在文件管理器中显示
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => runFileAction('下载失败', () => workspaceClient.downloadFile(item.path))}
        >
          <ArrowDownTrayIcon />
          下载
        </DropdownMenuItem>
        {item.source === 'share' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => actions.rename(item)}>
              <PencilIcon />
              重命名
            </DropdownMenuItem>
          </>
        )}
        {item.source !== 'reply' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => actions.remove(item)} variant="destructive">
              <TrashIcon />
              移动到回收站
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const revealOnHover =
  'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100 max-md:opacity-100';
