import {
  PencilSquareIcon as SquarePen,
  RectangleGroupIcon as LayoutGrid,
} from '@heroicons/react/24/outline';
import { Button } from '../../../ui/Button';
import { EmptyState } from '../../../ui/EmptyState';
import { t } from '../../../core/protocol/i18n';

export function GroupEmptyState({ onNewChat }: { onNewChat: () => void }) {
  return (
    <EmptyState
      action={
        <Button onClick={onNewChat} size="sm" variant="secondary">
          <SquarePen className="size-4" />
          {t('shell.new_chat_2')}
        </Button>
      }
      className="min-h-0 flex-1 @max-[180px]:[&>svg]:size-5 @max-[180px]:[&>p:first-of-type]:max-w-full @max-[180px]:[&>p:first-of-type]:truncate @max-[180px]:[&>p:first-of-type]:text-ui-subhead @max-[280px]:[&>p:nth-of-type(2)]:hidden"
      description={t('shell.drag_a_tab_here')}
      icon={LayoutGrid}
      title={t('shell.no_open_tabs_in')}
    />
  );
}
