import {
  ArrowsPointingInIcon as Minimize2,
  ArrowsPointingOutIcon as Maximize2,
  EllipsisHorizontalIcon as Ellipsis,
  TableCellsIcon as Rows2,
  ViewColumnsIcon as Columns2,
  XMarkIcon as X,
} from '@heroicons/react/24/outline';
import type { GroupNode } from '../../../core/protocol/workbench';
import { Button } from '../../../ui/Button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { useWorkbenchLayout } from './layout-store';
import { t } from '../../../core/protocol/i18n';

export function GroupToolbar({ group }: { group: GroupNode }) {
  const isMaximized = useWorkbenchLayout((s) => s.maximized === group.id);
  const splitGroup = useWorkbenchLayout((s) => s.splitGroup);
  const setMaximized = useWorkbenchLayout((s) => s.setMaximized);
  const closeTabs = useWorkbenchLayout((s) => s.closeTabs);
  if (!group.active) return null;
  return (
    <div className="flex shrink-0 items-center gap-0.5 self-center">
      <Button
        size="icon-xs"
        variant="ghost"
        className="hover:bg-hover-strong @max-[220px]:hidden"
        aria-label={t('shell.split_right')}
        title={t('shell.split_right')}
        onClick={() => splitGroup(group.id, 'vertical')}
      >
        <Columns2 />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t('shell.group_actions')}
            title={t('shell.group_actions')}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => splitGroup(group.id, 'horizontal')}>
            <Rows2 />
            {t('shell.split_down')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setMaximized(isMaximized ? null : group.id)}>
            {isMaximized ? <Minimize2 /> : <Maximize2 />}
            {isMaximized ? t('shell.restore_layout') : t('shell.maximize_group')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => closeTabs(group.id, 'all')}>
            <X />
            {t('shell.close_all_tabs')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
