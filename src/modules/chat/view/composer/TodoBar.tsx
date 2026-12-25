import { useId, useState } from 'react';
import {
  CheckCircleIcon,
  ChevronDownIcon,
  ClipboardDocumentCheckIcon,
  ClockIcon,
  MinusCircleIcon,
  StopCircleIcon,
} from '@heroicons/react/24/outline';
import { t } from '../../../../core/protocol/i18n';
import { Button } from '../../../../ui/Button';
import { cn } from '../../../../ui/cn';
import type { SessionTodos } from '../tab/session-todos';

const status = {
  pending: { icon: ClockIcon, label: 'chat.todo_pending', tone: 'text-ink-3' },
  in_progress: { icon: StopCircleIcon, label: 'chat.todo_in_progress', tone: 'text-ink' },
  completed: { icon: CheckCircleIcon, label: 'chat.todo_completed', tone: 'text-success' },
  cancelled: { icon: MinusCircleIcon, label: 'chat.todo_cancelled', tone: 'text-ink-3' },
};

function taskPreview({ current, summary, total }: SessionTodos, expanded: boolean) {
  if (!current) return t('chat.todo_finished', { count: summary.completed });
  if (expanded)
    return t('chat.todo_summary', {
      active: summary.active,
      processed: summary.completed + summary.cancelled,
    });
  return t('chat.todo_progress', { completed: summary.completed, total, name: current.content });
}

export function TodoBar({ list, embedded }: { list: SessionTodos; embedded: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const label = t(expanded ? 'chat.todo_collapse' : 'chat.todo_expand');
  return (
    <div
      data-composer-bar
      className={cn(
        'min-w-0 rounded-card bg-surface py-1 text-ui-body shadow-hairline',
        embedded ? 'mx-floating-chat-inset mb-1 touch:mx-floating-chat-inset-touch' : 'mb-2',
      )}
    >
      <Button
        variant="ghost"
        size="sm"
        className="w-full min-w-0 justify-start gap-2 rounded-none font-normal hover:bg-transparent active:scale-100 aria-expanded:bg-transparent has-[>svg]:px-3"
        aria-expanded={expanded}
        aria-controls={id}
        title={label}
        onClick={() => setExpanded(!expanded)}
      >
        <ClipboardDocumentCheckIcon />
        <span className="shrink-0 text-ui-subhead">{t('chat.todo_list')}</span>
        <span
          className="min-w-0 flex-1 truncate text-left text-ui-body text-ink tabular-nums"
          aria-live="polite"
        >
          {taskPreview(list, expanded)}
        </span>
        <ChevronDownIcon className={cn('size-4', expanded && 'rotate-180')} />
      </Button>
      <ol
        id={id}
        hidden={!expanded}
        aria-label={t('chat.todo_list')}
        className="max-h-48 overflow-y-auto overscroll-contain px-3 pb-1"
      >
        {list.todos.map((item) => {
          const { icon: Icon, label: state, tone } = status[item.status];
          const settled = item.status === 'completed' || item.status === 'cancelled';
          return (
            <li key={item.content} className="flex items-start gap-2 py-1">
              <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', tone)} />
              <span
                className={cn(
                  'min-w-0 flex-1 wrap-anywhere',
                  settled ? 'text-ink-2 line-through' : 'text-ink',
                )}
              >
                {item.content}
              </span>
              <span
                className={cn(
                  'shrink-0 text-ui-subhead',
                  item.status === 'in_progress' ? tone : 'text-ink-2',
                )}
              >
                {t(state)}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
