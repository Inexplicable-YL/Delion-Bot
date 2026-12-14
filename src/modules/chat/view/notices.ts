import { ChatBubbleLeftRightIcon } from '@heroicons/react/24/outline';
import type { NoticeKind } from '../../../app/module';

export const chatNotices: Record<string, NoticeKind> = {
  chat: { label: '对话', icon: ChatBubbleLeftRightIcon },
};
