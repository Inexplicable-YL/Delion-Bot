'use client';

import { ArrowUturnLeftIcon as Undo2 } from '@heroicons/react/24/outline';
import { cn } from '../cn';

export function QueuedMessages({
  className,
  messages,
  onWithdraw,
}: {
  className?: string;
  messages: string[];
  onWithdraw?: () => void;
}) {
  return (
    <div
      aria-label="待送达的消息"
      className={cn(
        'mb-2 flex items-center gap-2 rounded-card bg-surface px-3 py-1.5 text-ui-body shadow-hairline',
        className,
      )}
      role="status"
      style={{ animation: 'pop-in 180ms cubic-bezier(0.23,1,0.32,1) both' }}
    >
      <ol className="min-w-0 flex-1">
        {messages.map((text, index) => (
          <li className="flex min-w-0 items-baseline gap-2" key={index}>
            <span
              aria-hidden
              className="min-w-3 shrink-0 text-right text-ui-subhead tabular-nums text-ink-2"
            >
              {index + 1}
            </span>
            <span className="truncate text-ink-2" title={text}>
              {text}
            </span>
          </li>
        ))}
      </ol>
      {onWithdraw && (
        <button
          className="-mr-1 flex h-6 shrink-0 items-center gap-1 rounded-chip px-1.5 text-ui-subhead text-ink-2 transition-colors hover:bg-hover hover:text-ink [&_svg]:size-3"
          onClick={onWithdraw}
          title="撤回到输入框"
          type="button"
        >
          <Undo2 />
          撤回
        </button>
      )}
    </div>
  );
}
