import { t as i18nT } from '../../../../core/protocol/i18n';
import {
  ArrowDownTrayIcon,
  ArrowUpRightIcon,
  ChatBubbleBottomCenterTextIcon,
  CodeBracketIcon,
  CodeBracketSquareIcon,
  CommandLineIcon,
  EllipsisHorizontalIcon,
  FolderOpenIcon,
  Square2StackIcon,
} from '@heroicons/react/24/outline';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../../../../ui/DropdownMenu';
import { IconButton } from '../../../../ui/IconButton';
import { showToast } from '../../../../ui/Toast';
import type { ProjectOpenTarget, WorkspaceEntry } from '../../../workspace/contract';
import { workspaceClient } from '../../../workspace/view';
import { FeedbackDialog } from '../feedback/FeedbackDialog';
import { exportSessionArchive } from '../session/sessions';

type Transcript = readonly { role: 'user' | 'assistant'; content: string }[];

export function ChatSessionMenu({
  sessionId,
  history = [],
  messages,
  canDownload,
  canFeedback = messages.length > 0 || history.length > 0,
  project,
}: {
  sessionId: string;
  history?: Transcript;
  messages: Transcript;
  canDownload: boolean;
  canFeedback?: boolean;
  project?: WorkspaceEntry;
}) {
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const showOpenProject = project?.kind === 'project';
  const showSecondSection = showOpenProject || canFeedback;
  const fail = (title: string, error: unknown) =>
    showToast({ variant: 'error', title, description: errorMessage(error) });
  const download = useMutation({
    mutationFn: () => exportSessionArchive(sessionId),
    onError: (error) => fail(i18nT('chat.couldn_t_export_chat'), error),
  });
  const copy = (text: string) =>
    void navigator.clipboard
      .writeText(text)
      .catch((error: unknown) => fail(i18nT('chat.copy_failed'), error));
  const openProject = (target: ProjectOpenTarget) => {
    if (!project) return;
    void workspaceClient
      .openProjectDirectory({ id: project.id, target })
      .catch((error: unknown) => fail(i18nT('chat.failed_to_open_project'), error));
  };
  const platform = window.nisyro?.platform;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            aria-label={i18nT('chat.session_options')}
            title={i18nT('chat.session_options')}
          >
            <EllipsisHorizontalIcon />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          <DropdownMenuItem
            disabled={
              !messages.some(({ content }) => content.trim()) &&
              !history.some(({ content }) => content.trim())
            }
            onSelect={() =>
              copy(
                [...history, ...messages]
                  .filter(({ content }) => content.trim())
                  .map(
                    ({ role, content }) =>
                      `## ${role === 'user' ? i18nT('chat.user') : i18nT('chat.assistant')}\n\n${content}`,
                  )
                  .join('\n\n'),
              )
            }
          >
            <Square2StackIcon />
            {i18nT('chat.copy_session_to_markdown')}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!canDownload || download.isPending}
            onSelect={() => download.mutate()}
          >
            <ArrowDownTrayIcon />
            {i18nT('chat.download_session_log')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => copy(sessionId)}>
            <Square2StackIcon />
            {i18nT('chat.copy_session_id')}
          </DropdownMenuItem>
          {showSecondSection && <DropdownMenuSeparator />}
          {showOpenProject && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ArrowUpRightIcon />
                {i18nT('chat.open_in_app')}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-44 min-w-0 max-w-(--radix-dropdown-menu-content-available-width)">
                {!project.remoteId && (
                  <DropdownMenuItem onSelect={() => openProject('explorer')}>
                    <FolderOpenIcon />
                    {platform === 'darwin' ? 'Finder' : i18nT('chat.file_explorer')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => openProject('vscode')}>
                  <CodeBracketIcon />
                  {project.remoteId ? 'VS Code（SSH）' : 'VS Code'}
                </DropdownMenuItem>
                {!project.remoteId && (platform === 'win32' || platform === 'darwin') && (
                  <DropdownMenuItem onSelect={() => openProject('github-desktop')}>
                    <CodeBracketSquareIcon />
                    GitHub Desktop
                  </DropdownMenuItem>
                )}
                {!project.remoteId && platform === 'win32' && (
                  <DropdownMenuItem onSelect={() => openProject('git-bash')}>
                    <CommandLineIcon />
                    Git Bash
                  </DropdownMenuItem>
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          {canFeedback && (
            <DropdownMenuItem onSelect={() => setFeedbackOpen(true)}>
              <ChatBubbleBottomCenterTextIcon />
              {i18nT('chat.feedback')}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {canFeedback && (
        <FeedbackDialog open={feedbackOpen} onOpenChange={setFeedbackOpen} sessionId={sessionId} />
      )}
    </>
  );
}
