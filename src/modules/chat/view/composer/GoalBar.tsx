import { useState } from 'react';
import { FlagIcon, PencilSquareIcon, XMarkIcon } from '@heroicons/react/24/outline';
import type { SessionGoal } from '../../../../core/protocol/agent';
import { Button } from '../../../../ui/Button';
import { IconButton } from '../../../../ui/IconButton';
import { Textarea } from '../../../../ui/Textarea';
import { goalStatus } from '../tab/use-chat';

export function GoalBar({
  goal,
  busy,
  onCommand,
}: {
  goal: SessionGoal;
  busy: boolean;
  onCommand: (args: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const active = goal.status === 'active';
  const exhausted = goal.rounds >= goal.maxRounds;

  if (draft !== null)
    return (
      <form
        className="mb-2 space-y-1"
        onSubmit={(event) => {
          event.preventDefault();
          void onCommand(`edit ${draft.trim()}`);
          setDraft(null);
        }}
      >
        <Textarea
          aria-label="目标描述"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" type="button" onClick={() => setDraft(null)}>
            取消
          </Button>
          <Button size="sm" variant="secondary" type="submit" disabled={busy || !draft.trim()}>
            保存目标
          </Button>
        </div>
      </form>
    );

  return (
    <div className="mb-2 rounded-control border border-line bg-surface px-2 py-1 text-ui-callout">
      <div className="flex items-center gap-2">
        <FlagIcon className="size-4 shrink-0 text-ink-2" />
        <span className="shrink-0 text-ink-2">{goalStatus[goal.status]}</span>
        <span className="min-w-0 flex-1 truncate text-ink" title={goal.objective}>
          {goal.objective}
        </span>
        <span className="shrink-0 tabular-nums text-ink-2">
          {goal.rounds}/{goal.maxRounds} 轮
        </span>
        {!active && !exhausted && (
          <IconButton
            aria-label="编辑目标"
            title="编辑目标"
            disabled={busy}
            onClick={() => setDraft(goal.objective)}
          >
            <PencilSquareIcon />
          </IconButton>
        )}
        {(active || !exhausted) && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!active && busy}
            onClick={() => void onCommand(active ? 'pause' : 'resume')}
          >
            {active ? '暂停' : '继续'}
          </Button>
        )}
        {!active && (
          <IconButton
            aria-label="清除目标"
            title="清除目标"
            disabled={busy}
            onClick={() => void onCommand('clear')}
          >
            <XMarkIcon />
          </IconButton>
        )}
      </div>
      {goal.reason && (
        <p className="max-h-24 overflow-auto wrap-anywhere py-1 text-ink-2">{goal.reason}</p>
      )}
    </div>
  );
}
