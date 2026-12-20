import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { FlagIcon, PauseIcon, PlayIcon, XMarkIcon } from '@heroicons/react/24/outline';
import type { SessionGoal } from '../../../../core/protocol/agent';
import { IconButton } from '../../../../ui/IconButton';
import { goalStatus } from '../tab/use-chat';
import { EditableBar } from './EditableBar';

export function GoalBar({
  goal,
  embedded,
  onCommand,
}: {
  goal: SessionGoal;
  embedded: boolean;
  onCommand: (args: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const active = goal.status === 'active';
  const toggle = active ? i18nT('chat.pause_target') : i18nT('chat.continue_target');
  return (
    <EditableBar
      name={i18nT('chat.target')}
      icon={<FlagIcon className="size-4 shrink-0 text-ink-2" />}
      status={i18nT(goalStatus[goal.status])}
      embedded={embedded}
      value={goal.objective}
      draft={draft}
      onDraft={setDraft}
      onSave={(text) => {
        setDraft(null);
        void onCommand(`edit ${text}`);
      }}
      actions={
        <>
          <IconButton
            size="sm"
            aria-label={toggle}
            title={toggle}
            onClick={() => void onCommand(active ? 'pause' : 'resume')}
          >
            {active ? <PauseIcon /> : <PlayIcon />}
          </IconButton>
          <IconButton
            size="sm"
            aria-label={i18nT('chat.clear_target')}
            title={i18nT('chat.clear_target')}
            onClick={() => void onCommand('clear')}
          >
            <XMarkIcon />
          </IconButton>
        </>
      }
    >
      {goal.reason && (
        <p className="max-h-24 overflow-auto wrap-anywhere py-1 text-ink-2">{goal.reason}</p>
      )}
    </EditableBar>
  );
}
