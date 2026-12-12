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
  const toggle = active ? '暂停目标' : '继续目标';
  return (
    <EditableBar
      name="目标"
      icon={<FlagIcon className="size-4 shrink-0 text-ink-2" />}
      status={goalStatus[goal.status]}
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
            aria-label="清除目标"
            title="清除目标"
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
