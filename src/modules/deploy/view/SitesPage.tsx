import { useMutation } from '@tanstack/react-query';
import { GlobeAltIcon, PlusIcon } from '@heroicons/react/24/outline';
import type { Navigate } from '../../../app/module';
import { errorMessage } from '../../../core/protocol/contract';
import { Button } from '../../../ui/Button';
import { EmptyState } from '../../../ui/EmptyState';
import { SectionHeader } from '../../../ui/SectionHeader';
import { showToast } from '../../../ui/Toast';
import { agentClient, useChatDrafts, useSessions } from '../../chat/view';
import { SiteExamples, newSitePrompt } from './SiteExamples';
import { SiteList } from './SiteList';
import { useCredentialStatus, useSites } from './client';

export function SitesPage({ navigate }: { navigate: Navigate }) {
  const status = useCredentialStatus();
  const sites = useSites();
  const configured = status.data ? Object.values(status.data.configured).some(Boolean) : true;
  const hasSites = Boolean(sites.data?.length);
  const openSettings = () => navigate({ page: 'settings', section: 'sites' });
  const startChat = useMutation({
    mutationFn: async (request: string) => {
      const chat = await agentClient['create-session']({ projectId: null });
      if (!chat.sessionId) throw new Error('会话创建失败');
      useSessions.getState().putChat(chat.sessionId, chat);
      const drafts = useChatDrafts.getState();
      const prompt = drafts.drafts[chat.sessionId]?.prompt;
      drafts.update(chat.sessionId, { prompt: [prompt, request].filter(Boolean).join('\n') });
      navigate({ page: 'chat', projectId: null, sessionId: chat.sessionId });
    },
    onError: (error) =>
      showToast({ variant: 'error', title: '无法打开对话', description: errorMessage(error) }),
  });
  const busy = !window.delionBot || startChat.isPending;
  const create = (
    <Button
      disabled={busy}
      onClick={() => startChat.mutate(newSitePrompt)}
      size={hasSites ? 'sm' : 'default'}
      variant="accent"
    >
      <PlusIcon />
      创建新网站
    </Button>
  );
  const examples = <SiteExamples disabled={busy} onChoose={(prompt) => startChat.mutate(prompt)} />;
  return (
    <div className="min-w-0 flex-1 overflow-y-auto bg-page">
      <div className="@container mx-auto grid w-full max-w-reading gap-8 px-app pt-app pb-8">
        <SectionHeader
          action={
            <div className="flex flex-wrap gap-2">
              {hasSites && create}
              <Button onClick={openSettings} size="sm" variant="secondary">
                平台凭据
              </Button>
            </div>
          }
          description="说说想做什么样的网站，Agent 做好后发布到你自己的 Cloudflare、Netlify、Vercel 或 EdgeOne 账号。"
          title="网站"
        />
        {!configured && (
          <p className="text-ui-callout text-ink-2">
            还没有保存任何平台的凭据。发布前请先在「设置 › 网站发布」添加至少一个平台。
          </p>
        )}
        {sites.data && !hasSites && examples}
        <SiteList
          empty={
            <EmptyState
              action={create}
              className="rounded-card py-10 shadow-hairline"
              description="发布成功的网站会显示在这里。"
              icon={GlobeAltIcon}
              title="还没有发布过网站"
            />
          }
          onOpenSettings={openSettings}
        />
        {hasSites && examples}
      </div>
    </div>
  );
}
