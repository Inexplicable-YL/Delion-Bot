import {
  ChatBubbleLeftRightIcon,
  ClockIcon,
  FlagIcon,
  QueueListIcon,
} from '@heroicons/react/24/outline';
import type { NoticeKind } from '../../../app/module';

export const chatNotices: Record<string, NoticeKind> = {
  chat: { label: '对话', icon: ChatBubbleLeftRightIcon },
  schedule: { label: '自动化任务', icon: ClockIcon },
  goal: { label: '目标', icon: FlagIcon },
  background: { label: '后台任务', icon: QueueListIcon },
};
