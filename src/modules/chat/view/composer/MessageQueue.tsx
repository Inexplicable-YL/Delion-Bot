import { PaperAirplaneIcon, QueueListIcon, XMarkIcon } from '@heroicons/react/24/outline';
import {
  CHAT_TOKEN_CHARACTER,
  chatInputLabel,
  matchChatImageTokens,
  type ChatTokenPosition,
} from '../../../../core/protocol/chat-input';
import { IconButton } from '../../../../ui/IconButton';
import { sendQueuedMessage, updateMessage, useMessageQueues } from '../session/message-queue';
import { EditableBar } from './EditableBar';

export function MessageQueue({ sessionId, embedded }: { sessionId: string; embedded: boolean }) {
  const items = useMessageQueues((state) => state[sessionId]?.items);
  if (!items?.length) return null;
  return (
    <div
      className="-mx-1 -mt-1 max-h-56 overflow-y-auto px-1 pt-1 [scrollbar-width:none]"
      aria-label="排队消息"
    >
      {items.map((message) => {
        const { input } = message;
        const images = matchChatImageTokens(input.text);
        const value = chatInputLabel(input.text, input.tokens);
        const extras = [
          images.length && `${images.length} 张图片`,
          input.attachments.length && `${input.attachments.length} 个附件`,
          input.comments.length && `${input.comments.length} 条评论`,
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <EditableBar
            key={message.id}
            name="排队消息"
            icon={<QueueListIcon className="size-4 shrink-0 text-ink-2" />}
            status="排队中"
            embedded={embedded}
            value={value}
            preview={[value, extras].filter(Boolean).join(' · ')}
            allowEmpty={Boolean(extras)}
            draft={message.draft}
            onDraft={(draft) => updateMessage(sessionId, message, { ...message, draft })}
            onSave={(edited) => {
              let text = edited;
              const tokens: ChatTokenPosition[] = [];
              for (const { token } of input.tokens ?? []) {
                const at = text.indexOf(token.name, (tokens.at(-1)?.at ?? -1) + 1);
                if (at < 0) continue;
                tokens.push({ at, token });
                text =
                  text.slice(0, at) + CHAT_TOKEN_CHARACTER + text.slice(at + token.name.length);
              }
              text += images.map(([image]) => image).join('');
              updateMessage(sessionId, message, {
                ...message,
                draft: null,
                input: { ...input, text, tokens },
              });
            }}
            actions={
              <>
                <IconButton
                  size="sm"
                  aria-label="直接发送"
                  title="直接发送"
                  onClick={() => void sendQueuedMessage(sessionId, message)}
                >
                  <PaperAirplaneIcon />
                </IconButton>
                <IconButton
                  size="sm"
                  aria-label="取消排队"
                  title="取消排队"
                  onClick={() => updateMessage(sessionId, message, null)}
                >
                  <XMarkIcon />
                </IconButton>
              </>
            }
          />
        );
      })}
    </div>
  );
}
