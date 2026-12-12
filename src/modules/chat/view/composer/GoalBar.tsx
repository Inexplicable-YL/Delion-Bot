import { useState } from 'react';
import {
  FlagIcon,
  PauseIcon,
  PencilSquareIcon,
  PlayIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import type { SessionGoal } from '../../../../core/protocol/agent';
import { Button } from '../../../../ui/Button';
import { cn } from '../../../../ui/cn';
import { IconButton } from '../../../../ui/IconButton';
import { Textarea } from '../../../../ui/Textarea';
import { goalStatus } from '../tab/use-chat';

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
  const objective = draft?.trim();
  const saveGoal = () => {
    if (!objective) return;
    if (objective !== goal.objective) void onCommand(`edit ${objective}`);
    setDraft(null);
  };

  return (
    <div
      className={cn(
        'rounded-card bg-surface px-3 py-1 text-ui-body shadow-hairline',
        embedded ? 'mx-floating-chat-inset mb-1 touch:mx-floating-chat-inset-touch' : 'mb-2',
        draft !== null && 'focus-within:shadow-focus',
      )}
    >
      {draft !== null && (
        <Textarea
          aria-label="目标描述"
          autoFocus
          className="field-sizing-content max-h-32 resize-none bg-transparent px-0 shadow-none hover:shadow-none focus-visible:shadow-none"
          placeholder="目标描述"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') setDraft(null);
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              saveGoal();
            }
          }}
        />
      )}
      <div className="flex items-center gap-2">
        <FlagIcon className="size-4 shrink-0 text-ink-2" />
        <span className="shrink-0 text-ui-subhead text-ink-2">{goalStatus[goal.status]}</span>
        <span className="min-w-0 flex-1 truncate text-ink" title={goal.objective}>
          {draft === null && goal.objective}
        </span>
        {draft !== null ? (
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-ui-subhead"
              aria-label="取消编辑目标"
              onClick={() => setDraft(null)}
            >
              取消
            </Button>
            <Button
              size="sm"
              className="h-6 px-2 text-ui-subhead"
              aria-label="保存目标"
              onClick={saveGoal}
              disabled={!objective}
            >
              保存
            </Button>
          </div>
        ) : (
          <div className="-mr-1 flex shrink-0">
            <IconButton
              size="sm"
              aria-label="编辑目标"
              title="编辑目标"
              onClick={() => setDraft(goal.objective)}
            >
              <PencilSquareIcon />
            </IconButton>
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
          </div>
        )}
      </div>
      {goal.reason && (
        <p className="max-h-24 overflow-auto wrap-anywhere py-1 text-ink-2">{goal.reason}</p>
      )}
    </div>
  );
}
