import { intlDateTimeFormat, t as i18nT } from '../../../core/protocol/i18n';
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
  '.docx': 'library.word_document',
  '.pptx': 'library.powerpoint_presentation',
  '.xlsx': 'library.excel_spreadsheet',
  '.pdf': 'library.pdf_document',
  '.md': 'library.markdown_documentation',
  '.markdown': 'library.markdown_documentation',
  '.txt': 'library.text_file',
  '.png': 'library.png_images',
  '.jpg': 'library.jpeg_image',
  '.jpeg': 'library.jpeg_image',
  '.webp': 'library.webp_images',
  '.gif': 'library.gif_images',
  '.svg': 'library.svg_images',
};

const dateOptions: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
};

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
            aria-label={i18nT('library.operations_for', { value0: name })}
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
              <div className="mt-1 text-ui-callout text-ink-2">{i18nT('library.information')}</div>
            </div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {newFile ? (
            <DropdownMenuItem
              disabled={!item}
              onSelect={() => item && afterClose.defer(() => onRename(item))}
            >
              <PencilIcon />
              {i18nT('library.rename')}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              disabled={!item}
              onSelect={() => afterClose.defer(() => setInfoOpen(true))}
            >
              <InformationCircleIcon />
              {i18nT('library.file_information')}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={onToggleFavorite}>
            <StarIcon fill={favorite ? 'currentColor' : 'none'} />
            {favorite ? i18nT('library.remove_from_favorites') : i18nT('library.add_to_favorites')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => afterClose.defer(onOpenChat)}>
            <ChatBubbleLeftIcon />
            {i18nT('library.open_the_current_session')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Sheet open={infoOpen} onOpenChange={setInfoOpen}>
        <SheetContent side="right" title={i18nT('library.document_details')}>
          <div className="flex items-center justify-between gap-2 p-2">
            <h2 aria-hidden className="text-ui-title-2">
              {i18nT('library.document_details')}
            </h2>
            <IconButton
              aria-label={i18nT('library.close_file_details')}
              onClick={() => setInfoOpen(false)}
            >
              <XMarkIcon />
            </IconButton>
          </div>
          {item && (
            <div
              className="min-h-0 flex-1 overflow-y-auto px-3 py-5"
              data-slot="library-file-info-content"
            >
              <h3 className="break-words text-ui-title-2 font-normal">{name}</h3>
              <p className="mt-2 break-words text-ui-body text-ink-2">
                {i18nT('library.information_2')} {item.folder}
              </p>
              <dl className="mt-5 grid grid-cols-3 gap-x-3 gap-y-4 border-t border-line py-5 text-ui-body">
                <dt className="text-ink-2">{i18nT('library.file_type')}</dt>
                <dd className="col-span-2 break-words">
                  {fileTypes[extension]
                    ? i18nT(fileTypes[extension]!)
                    : extension
                      ? i18nT('library.file', { value0: extension.slice(1).toUpperCase() })
                      : i18nT('library.file_2')}
                </dd>
                <dt className="text-ink-2">{i18nT('library.latest_updates')}</dt>
                <dd className="col-span-2">
                  <time dateTime={item.modifiedAt}>
                    {intlDateTimeFormat(dateOptions).format(new Date(item.modifiedAt))}
                  </time>
                </dd>
                <dt className="text-ink-2">{i18nT('library.creation_time')}</dt>
                <dd className="col-span-2">
                  <time dateTime={item.createdAt}>
                    {intlDateTimeFormat(dateOptions).format(new Date(item.createdAt))}
                  </time>
                </dd>
                <dt className="text-ink-2">{i18nT('library.file_size')}</dt>
                <dd className="col-span-2">{formatBytes(item.size) ?? '0 B'}</dd>
              </dl>
              <section className="border-t border-line py-5">
                <h3 className="text-ui-body text-ink-2">{i18nT('library.associated_session')}</h3>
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
