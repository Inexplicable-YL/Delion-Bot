import { t as i18nT } from '../../../../core/protocol/i18n';
import type { ReactNode } from 'react';
import { PencilSquareIcon } from '@heroicons/react/24/outline';
import { Button } from '../../../../ui/Button';
import { cn } from '../../../../ui/cn';
import { IconButton } from '../../../../ui/IconButton';
import { Textarea } from '../../../../ui/Textarea';

export function EditableBar({
  name,
  icon,
  status,
  value,
  preview,
  draft,
  onDraft,
  onSave,
  embedded,
  actions,
  children,
  allowEmpty = false,
}: {
  name: string;
  icon: ReactNode;
  status: string;
  value: string;
  preview?: string;
  draft: string | null;
  onDraft: (draft: string | null) => void;
  onSave: (text: string) => void;
  embedded: boolean;
  actions: ReactNode;
  children?: ReactNode;
  allowEmpty?: boolean;
}) {
  const text = draft?.trim() ?? '';
  const save = () => {
    if (!text && !allowEmpty) return;
    if (text === value.trim()) onDraft(null);
    else onSave(text);
  };

  return (
    <div
      data-composer-bar
      className={cn(
        'rounded-card bg-surface px-3 py-1 text-ui-body shadow-hairline',
        embedded ? 'mx-floating-chat-inset mb-1 touch:mx-floating-chat-inset-touch' : 'mb-2',
        draft !== null && 'focus-within:shadow-focus',
      )}
    >
      {draft !== null && (
        <Textarea
          aria-label={i18nT('chat.description', { value0: name })}
          autoFocus
          className="field-sizing-content max-h-32 resize-none bg-transparent px-0 shadow-none hover:shadow-none focus-visible:shadow-none"
          placeholder={i18nT('chat.description', { value0: name })}
          value={draft}
          onChange={(event) => onDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') onDraft(null);
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              save();
            }
          }}
        />
      )}
      <div className="flex items-center gap-2">
        {icon}
        <span className="shrink-0 text-ui-subhead text-ink-2">{status}</span>
        <span className="min-w-0 flex-1 truncate text-ink" title={preview ?? value}>
          {draft === null && (preview ?? value)}
        </span>
        {draft !== null ? (
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-ui-subhead"
              aria-label={i18nT('chat.cancel_editing', { value0: name })}
              onClick={() => onDraft(null)}
            >
              {i18nT('chat.cancel')}
            </Button>
            <Button
              size="sm"
              className="h-6 px-2 text-ui-subhead"
              aria-label={i18nT('chat.save_2', { value0: name })}
              onClick={save}
              disabled={!text && !allowEmpty}
            >
              {i18nT('chat.save')}
            </Button>
          </div>
        ) : (
          <div className="-mr-1 flex shrink-0">
            <IconButton
              size="sm"
              aria-label={i18nT('chat.edit_2', { value0: name })}
              title={i18nT('chat.edit_2', { value0: name })}
              onClick={() => onDraft(value)}
            >
              <PencilSquareIcon />
            </IconButton>
            {actions}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}
