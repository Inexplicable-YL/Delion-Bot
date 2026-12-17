import { ChatBubbleLeftIcon, FolderIcon, Squares2X2Icon } from '@heroicons/react/24/outline';
import type { ComponentProps, KeyboardEvent } from 'react';
import type { ChatToken } from '../../../../core/protocol/chat-input';
import { InlineToken } from '../../../../ui/agent/InlineToken';
import { cn } from '../../../../ui/cn';
import { FileIcon } from '../../../../ui/FileIcon';
import { SkillIcon } from './SkillIcon';

const tokenKinds: Record<ChatToken['kind'], string> = {
  skill: '技能',
  connector: '连接器',
  site: '网站',
};

export function PromptToken({ token }: { token: ChatToken }) {
  const title = `${token.name} ${tokenKinds[token.kind]}`;
  return (
    <InlineToken
      role="img"
      aria-label={title}
      title={title}
      className={cn(token.kind === 'site' && 'rounded-chip bg-accent-tint px-1.5')}
      icon={
        token.kind === 'site' ? (
          <Squares2X2Icon />
        ) : token.kind === 'connector' ? (
          <img alt="" className="object-contain" draggable={false} src={token.logo} />
        ) : (
          <SkillIcon skill={token} size="xs" />
        )
      }
    >
      {token.name}
    </InlineToken>
  );
}

export function ChatReferenceToken({
  kind,
  path,
  children,
  activate,
  className,
  ...props
}: Omit<ComponentProps<typeof InlineToken>, 'icon'> & {
  kind: 'file' | 'folder' | 'session';
  path: string;
  activate?: () => void;
}) {
  const title = kind === 'folder' ? path.replace(/[\\/]+$/, '') : path;
  const name = kind === 'session' ? title : title.split(/[\\/]/).at(-1) || path;
  return (
    <InlineToken
      icon={
        kind === 'session' ? (
          <ChatBubbleLeftIcon />
        ) : kind === 'folder' ? (
          <FolderIcon />
        ) : (
          <FileIcon className="text-current" path={path} />
        )
      }
      className={cn(activate && 'cursor-pointer', className)}
      title={path}
      {...(activate && {
        role: 'button',
        tabIndex: 0,
        onClick: () => activate(),
        onKeyDown: (event: KeyboardEvent<HTMLSpanElement>) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          activate();
        },
      })}
      {...props}
    >
      {children ?? name}
    </InlineToken>
  );
}
