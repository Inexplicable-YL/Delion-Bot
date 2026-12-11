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
          笔记
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={busy}
          onSelect={() => afterClose.defer(() => onCreateOffice('docx'))}
        >
          <DocumentTextIcon />
          Word 文档
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={busy}
          onSelect={() => afterClose.defer(() => onCreateOffice('pptx'))}
        >
          <PresentationChartBarIcon />
          幻灯片
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={busy}
          onSelect={() => afterClose.defer(() => onCreateOffice('xlsx'))}
        >
          <TableCellsIcon />
          电子表格
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={busy} hideChevron={align === 'end'}>
            <ArrowUpTrayIcon />
            上传文件
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-44 min-w-0 max-w-(--radix-dropdown-menu-content-available-width)">
            <DropdownMenuItem onSelect={() => afterClose.defer(() => onUpload('attachment'))}>
              <PaperClipIcon />
              作为附件
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => afterClose.defer(() => onUpload('file'))}>
              <DocumentTextIcon />
              作为文件
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
