import {
  ChatBubbleLeftRightIcon,
  ClockIcon,
  FlagIcon,
  HandRaisedIcon,
  QueueListIcon,
} from '@heroicons/react/24/outline';
import type { NoticeKind } from '../../../app/module';

export const chatNotices: Record<string, NoticeKind> = {
  chat: { label: 'chat.approvals_and_questions', icon: HandRaisedIcon, actionable: true },
  run: { label: 'chat.chat', icon: ChatBubbleLeftRightIcon },
  schedule: { label: 'chat.automate_tasks', icon: ClockIcon },
  goal: { label: 'chat.target', icon: FlagIcon },
  background: { label: 'chat.background_tasks', icon: QueueListIcon },
};
