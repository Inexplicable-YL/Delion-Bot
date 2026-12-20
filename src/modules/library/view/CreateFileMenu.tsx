import { t as i18nT } from '../../../core/protocol/i18n';
import type { ReactNode } from 'react';
import {
  ArrowUpTrayIcon,
  DocumentTextIcon,
  PaperClipIcon,
  PresentationChartBarIcon,
  TableCellsIcon,
  PencilSquareIcon,
} from '@heroicons/react/24/outline';
import type { OfficeDocumentFormat } from '../../document/contract';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  useAfterMenuClose,
} from '../../../ui/DropdownMenu';
import type { LibraryUploadKind } from '../contract';

export function CreateFileMenu({
  children,
  align = 'start',
  onCreateNote,
  onCreateOffice,
  onUpload,
  busy = false,
}: {
  children: ReactNode;
  align?: 'start' | 'end';
  onCreateNote: () => void;
  onCreateOffice: (format: OfficeDocumentFormat) => void;
  onUpload: (kind: LibraryUploadKind) => void;
  busy?: boolean;
}) {
  const afterClose = useAfterMenuClose();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className="w-44 min-w-0"
        onCloseAutoFocus={afterClose.onCloseAutoFocus}
      >
        <DropdownMenuItem disabled={busy} onSelect={() => afterClose.defer(onCreateNote)}>
          <PencilSquareIcon />
          {i18nT('library.notes')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={busy}
          onSelect={() => afterClose.defer(() => onCreateOffice('docx'))}
        >
          <DocumentTextIcon />
          {i18nT('library.word_document')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={busy}
          onSelect={() => afterClose.defer(() => onCreateOffice('pptx'))}
        >
          <PresentationChartBarIcon />
          {i18nT('library.slideshow')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={busy}
          onSelect={() => afterClose.defer(() => onCreateOffice('xlsx'))}
        >
          <TableCellsIcon />
          {i18nT('library.spreadsheet')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={busy} hideChevron={align === 'end'}>
            <ArrowUpTrayIcon />
            {i18nT('library.upload_files')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-44 min-w-0 max-w-(--radix-dropdown-menu-content-available-width)">
            <DropdownMenuItem onSelect={() => afterClose.defer(() => onUpload('attachment'))}>
              <PaperClipIcon />
              {i18nT('library.as_attachment')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => afterClose.defer(() => onUpload('file'))}>
              <DocumentTextIcon />
              {i18nT('library.as_file')}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
