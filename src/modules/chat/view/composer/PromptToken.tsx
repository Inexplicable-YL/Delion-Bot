import type { ChatToken } from '../../../../core/protocol/chat-input';
import { SkillIcon } from './SkillIcon';

export function PromptToken({ token }: { token: ChatToken }) {
  const title = `${token.name} ${token.kind === 'skill' ? '技能' : '连接器'}`;
  return (
    <span
      role="img"
      aria-label={title}
      title={title}
      className="inline-flex items-center gap-1 align-text-bottom font-semibold text-accent-ink"
    >
      {token.kind === 'connector' ? (
        <img
          alt=""
          className="size-4.5 shrink-0 object-contain"
          draggable={false}
          src={token.logo}
        />
      ) : (
        <SkillIcon skill={token} />
      )}
      {token.name}
    </span>
  );
}
