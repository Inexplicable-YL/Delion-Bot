import { useState } from 'react';
import {
  ChatBubbleLeftIcon,
  ChevronDownIcon,
  InformationCircleIcon,
  PencilIcon,
  StarIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { extensionOf } from '../../../core/protocol/files';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useAfterMenuClose,
} from '../../../ui/DropdownMenu';
import { FileIcon } from '../../../ui/FileIcon';
import { IconButton } from '../../../ui/IconButton';
import { Sheet, SheetContent } from '../../../ui/Sheet';
import { formatBytes } from '../../../ui/format-bytes';
import type { LibraryItem } from '../contract';

const fileTypes: Record<string, string> = {
  '.docx': 'Word 文档',
  '.pptx': 'PowerPoint 演示文稿',
  '.xlsx': 'Excel 电子表格',
  '.pdf': 'PDF 文档',
  '.md': 'Markdown 文档',
  '.markdown': 'Markdown 文档',
  '.txt': '文本文件',
  '.png': 'PNG 图像',
  '.jpg': 'JPEG 图像',
  '.jpeg': 'JPEG 图像',
  '.webp': 'WebP 图像',
  '.gif': 'GIF 图像',
  '.svg': 'SVG 图像',
};

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function LibraryFileMenu({
  path,
  item,
  newFile,
  favorite,
  onRename,
  onToggleFavorite,
  onOpenChat,
}: {
  path: string;
  item: LibraryItem | undefined;
  newFile: boolean;
  favorite: boolean;
  onRename: (item: LibraryItem) => void;
  onToggleFavorite: () => void;
  onOpenChat: () => void;
}) {
  const [infoOpen, setInfoOpen] = useState(false);
  const afterClose = useAfterMenuClose();
  const name = item?.name ?? path.split(/[\\/]/).pop() ?? path;
  const extension = extensionOf(name);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            aria-label={`${name} 的操作`}
            className="glass flex h-control-sm min-w-0 items-center gap-2 rounded-pill px-3 text-ui-callout text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink dark:[--glass-rim:transparent]"
            type="button"
          >
            <FileIcon className="size-4 shrink-0 text-ink-2" path={name} />
            <span className="min-w-0 truncate">{name}</span>
            <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-ink-2" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-inspector"
          onCloseAutoFocus={afterClose.onCloseAutoFocus}
        >
          <DropdownMenuLabel className="flex items-start gap-2 p-2">
            <FileIcon className="size-5 shrink-0 text-ink-2" path={name} />
            <div className="min-w-0">
              <div className="break-words text-ui-body text-ink">{name}</div>
              <div className="mt-1 text-ui-callout text-ink-2">资料</div>
            </div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {newFile ? (
            <DropdownMenuItem
              disabled={!item}
              onSelect={() => item && afterClose.defer(() => onRename(item))}
            >
              <PencilIcon />
              重命名
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              disabled={!item}
              onSelect={() => afterClose.defer(() => setInfoOpen(true))}
            >
              <InformationCircleIcon />
              文件信息
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={onToggleFavorite}>
            <StarIcon fill={favorite ? 'currentColor' : 'none'} />
            {favorite ? '从收藏夹移除' : '添加到收藏夹'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => afterClose.defer(onOpenChat)}>
            <ChatBubbleLeftIcon />
            打开所在会话
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Sheet open={infoOpen} onOpenChange={setInfoOpen}>
        <SheetContent side="right" title="文件详情">
          <div className="flex items-center justify-between gap-2 p-2">
            <h2 aria-hidden className="text-ui-title-2">
              文件详情
            </h2>
            <IconButton aria-label="关闭文件详情" onClick={() => setInfoOpen(false)}>
              <XMarkIcon />
            </IconButton>
          </div>
          {item && (
            <div
              className="min-h-0 flex-1 overflow-y-auto px-3 py-5"
              data-slot="library-file-info-content"
            >
              <h3 className="break-words text-ui-title-2 font-normal">{name}</h3>
              <p className="mt-2 break-words text-ui-body text-ink-2">资料 / {item.folder}</p>
              <dl className="mt-5 grid grid-cols-3 gap-x-3 gap-y-4 border-t border-line py-5 text-ui-body">
                <dt className="text-ink-2">文件类型</dt>
                <dd className="col-span-2 break-words">
                  {fileTypes[extension] ??
                    (extension ? `${extension.slice(1).toUpperCase()} 文件` : '文件')}
                </dd>
                <dt className="text-ink-2">最近更新</dt>
                <dd className="col-span-2">
                  <time dateTime={item.modifiedAt}>
                    {dateFormat.format(new Date(item.modifiedAt))}
                  </time>
                </dd>
                <dt className="text-ink-2">创建时间</dt>
                <dd className="col-span-2">
                  <time dateTime={item.createdAt}>
                    {dateFormat.format(new Date(item.createdAt))}
                  </time>
                </dd>
                <dt className="text-ink-2">文件大小</dt>
                <dd className="col-span-2">{formatBytes(item.size) ?? '0 B'}</dd>
              </dl>
              <section className="border-t border-line py-5">
                <h3 className="text-ui-body text-ink-2">关联会话</h3>
                <button
                  className="mt-3 flex w-full items-start gap-2 rounded-control p-2 text-left text-ui-body hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-ink"
                  onClick={onOpenChat}
                  type="button"
                >
                  <ChatBubbleLeftIcon aria-hidden className="size-5 shrink-0" />
                  <span className="min-w-0 break-words">{item.sessionTitle}</span>
                </button>
              </section>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
