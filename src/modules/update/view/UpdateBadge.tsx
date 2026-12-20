import { t as i18nT } from '../../../core/protocol/i18n';
import { ArrowUpCircleIcon as CircleArrowUp } from '@heroicons/react/24/outline';
import { useUpdateState, pendingUpdate } from './update';
import { IconButton } from '../../../ui/IconButton';

export function UpdateBadge({ onOpen }: { onOpen: () => void }) {
  const snapshot = useUpdateState((state) => state.snapshot);
  if (!snapshot || !pendingUpdate(snapshot)) return null;

  return (
    <IconButton
      className="[-webkit-app-region:no-drag] ml-2 text-success hover:text-success"
      aria-label={i18nT('update.there_are_updates_available')}
      onClick={onOpen}
      title={i18nT('update.there_are_updates_available')}
    >
      <CircleArrowUp />
    </IconButton>
  );
}
