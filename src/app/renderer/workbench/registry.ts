import type { ComponentType } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import {
  ChatBubbleLeftIcon as MessageSquare,
  CommandLineIcon as SquareTerminal,
  DocumentTextIcon as FileText,
} from '@heroicons/react/24/outline';
import type { TabId, TabKind } from '../../../core/protocol/workbench';
import { ChatTab, useSessions } from '../../../modules/chat/view';
import {
  ReviewTab,
  ReviewTabLabel,
  reviewTabTitle,
  reviewTabWide,
} from '../../../modules/review/view';
import { workspaceEntryTitle } from '../../../modules/workspace/view';
import { useDocumentDrafts, DocumentTab } from '../../../modules/document/view';
import { TerminalTab } from '../../../modules/terminal/view';
import { t } from '../../../core/protocol/i18n';

export interface TabComponentProps {
  tabId: TabId;
  groupId: string;
}

export interface TabLabelProps {
  tabId: TabId;
  className: string;
  preview: boolean;
}

export interface TabDescriptor {
  component: ComponentType<TabComponentProps>;
  icon: ComponentType<{ className?: string }>;
  title: (tabId: TabId, client: QueryClient) => string;
  file?: true;
  label?: ComponentType<TabLabelProps>;
  wide?: (tabId: TabId) => boolean;
}

function chatTitleOf(sessionId: string): string {
  for (const list of Object.values(useSessions.getState().lists)) {
    const hit = list.find((session) => session.id === sessionId);
    if (hit) return hit.title || t('shell.new_chat');
  }
  const chat = useSessions.getState().chats[sessionId];
  if (chat?.subagent) return chat.subagent.description;
  return chat && chat.messages.length === 0 ? t('shell.new_chat') : t('shell.chat');
}

const payloadOf = (tabId: TabId) => tabId.slice(tabId.indexOf(':') + 1);

function entryTitleOf(key: string): string {
  return workspaceEntryTitle(key, useDocumentDrafts.getState().drafts[key]?.content.title);
}

export const registry: Record<TabKind, TabDescriptor> = {
  chat: {
    component: ChatTab,
    icon: MessageSquare,
    title: (tabId) => chatTitleOf(payloadOf(tabId)),
  },
  document: {
    component: DocumentTab,
    icon: FileText,
    title: (tabId) => entryTitleOf(payloadOf(tabId)),
    file: true,
  },
  review: {
    component: ReviewTab,
    icon: FileText,
    label: ReviewTabLabel,
    title: reviewTabTitle,
    file: true,
    wide: reviewTabWide,
  },
  terminal: { component: TerminalTab, icon: SquareTerminal, title: () => 'Terminal' },
};

export function kindOf(tabId: TabId): TabKind {
  return tabId.slice(0, tabId.indexOf(':')) as TabKind;
}

export function titleOf(tabId: TabId, client: QueryClient): string {
  return registry[kindOf(tabId)].title(tabId, client);
}
