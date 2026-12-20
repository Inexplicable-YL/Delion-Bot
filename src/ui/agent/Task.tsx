import type { ReactNode } from 'react';
import { Button } from '../Button';
import { t } from '../i18n';

export function SubagentCard({
  prompt,
  reply,
  footer,
}: {
  prompt?: string;
  reply?: ReactNode;
  footer?: { text: string; onOpen: () => void };
}) {
  return (
    <div className="mb-1 mt-1 grid min-w-0 gap-1.5">
      {prompt && (
        <p className="line-clamp-3 whitespace-pre-wrap break-words text-ui-chat-body text-ink-2">
          {prompt}
        </p>
      )}
      {reply && (
        <div className="max-h-80 overflow-y-auto rounded-card border border-line px-3 py-2 text-ui-chat-body">
          {reply}
        </div>
      )}
      {footer && (
        <div className="flex items-center gap-2 text-ui-chat-body text-ink-2">
          <span>{footer.text}</span>
          <Button size="sm" variant="ghost" onClick={footer.onOpen}>
            {t('ui.open_subagent_chat')}
          </Button>
        </div>
      )}
    </div>
  );
}
