import {
  ArrowDownTrayIcon,
  ArrowUpRightIcon,
  CodeBracketIcon,
  CodeBracketSquareIcon,
  CommandLineIcon,
  EllipsisHorizontalIcon,
  FolderOpenIcon,
  Square2StackIcon,
} from '@heroicons/react/24/outline';
import { useMutation } from '@tanstack/react-query';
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
import { exportSessionArchive } from '../session/sessions';

type Transcript = readonly { role: 'user' | 'assistant'; content: string }[];

export function ChatSessionMenu({
  sessionId,
  history = [],
  messages,
  canDownload,
  project,
}: {
  sessionId: string;
  history?: Transcript;
  messages: Transcript;
  canDownload: boolean;
  project?: WorkspaceEntry;
}) {
  const fail = (title: string, error: unknown) =>
    showToast({ variant: 'error', title, description: errorMessage(error) });
  const download = useMutation({
    mutationFn: () => exportSessionArchive(sessionId),
    onError: (error) => fail('会话导出失败', error),
  });
  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).catch((error: unknown) => fail('复制失败', error));
  const openProject = (target: ProjectOpenTarget) => {
    if (!project) return;
    void workspaceClient
      .openProjectDirectory({ id: project.id, target })
      .catch((error: unknown) => fail('打开项目失败', error));
  };
  const platform = window.delionBot?.platform;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton aria-label="会话选项" title="会话选项">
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
                .map(({ role, content }) => `## ${role === 'user' ? '用户' : '助手'}\n\n${content}`)
                .join('\n\n'),
            )
          }
        >
          <Square2StackIcon />
          复制会话为 Markdown
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!canDownload || download.isPending}
          onSelect={() => download.mutate()}
        >
          <ArrowDownTrayIcon />
          下载 Session 日志
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => copy(sessionId)}>
          <Square2StackIcon />
          复制 Session ID
        </DropdownMenuItem>
        {project?.kind === 'project' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ArrowUpRightIcon />
                在应用中打开
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-44 min-w-0 max-w-(--radix-dropdown-menu-content-available-width)">
                {!project.remoteId && (
                  <DropdownMenuItem onSelect={() => openProject('explorer')}>
                    <FolderOpenIcon />
                    {platform === 'darwin' ? 'Finder' : '文件资源管理器'}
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
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
