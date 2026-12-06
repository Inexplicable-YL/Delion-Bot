import type { ReactNode } from 'react';
import {
  DocumentTextIcon,
  PresentationChartBarIcon,
  TableCellsIcon,
  PencilSquareIcon,
} from '@heroicons/react/24/outline';
import type { OfficeDocumentFormat } from '../../document/contract';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  useAfterMenuClose,
} from '../../../ui/DropdownMenu';

export function CreateFileMenu({
  children,
  onCreateNote,
  onCreateOffice,
  busy = false,
}: {
  children: ReactNode;
  onCreateNote: () => void;
  onCreateOffice: (format: OfficeDocumentFormat) => void;
  busy?: boolean;
}) {
  const afterClose = useAfterMenuClose();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" onCloseAutoFocus={afterClose.onCloseAutoFocus}>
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
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
