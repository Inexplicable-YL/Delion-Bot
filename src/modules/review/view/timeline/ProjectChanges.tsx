import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowPathIcon, DocumentIcon } from '@heroicons/react/24/outline';
import type { TabId } from '../../../../core/protocol/workbench';
import { errorMessage } from '../../../../core/protocol/contract';
import { cn } from '../../../../ui/cn';
import { IconButton } from '../../../../ui/IconButton';
import { SearchInput } from '../../../../ui/SearchInput';
import { storageJoin } from '../../../workspace/view';
import { fileIconUrl } from '../../../../ui/file-icon-url';
import { projectChangesQuery } from '../queries';
import { reviewTabId } from '../tab/tab-id';
import { STATUS_TEXT, basenameOf, dirnameOf } from '../file-paths';

const STATUS_MARK = {
  added: { letter: 'U', color: 'text-success' },
  modified: { letter: 'M', color: 'text-warning' },
  deleted: { letter: 'D', color: 'text-danger' },
} as const;

function ChangeStatus({ status }: { status: keyof typeof STATUS_MARK }) {
  const { letter, color } = STATUS_MARK[status];
  return (
    <span
      className={cn('shrink-0 text-ui-subhead font-semibold', color)}
      title={STATUS_TEXT[status]}
    >
      <span aria-hidden="true">{letter}</span>
      <span className="sr-only">{STATUS_TEXT[status]}</span>
    </span>
  );
}

export function ProjectChanges({
  projectId,
  activeTab,
  activeFile,
  onOpen,
  onOpenFile,
}: {
  projectId: string;
  activeTab: TabId | null;
  activeFile: string | null;
  onOpen: (tabId: TabId) => void;
  onOpenFile: (path: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const queryClient = useQueryClient();
  const changes = useQuery(projectChangesQuery(projectId));
  const summary = changes.data;
  const query = filter.trim().toLowerCase();
  const files = summary?.files.filter((file) => file.path.toLowerCase().includes(query)) ?? [];
  let message: string | null = null;
  if (changes.error) message = errorMessage(changes.error);
  else if (!summary) message = '正在读取改动…';
  else if (!summary.available)
    message = summary.reason === 'git-unavailable' ? '未找到 Git 命令' : '此目录不是 Git 仓库';
  else if (summary.files.length === 0)
    message = summary.warnings.length ? '无法确认是否有未提交的改动' : '没有未提交的改动';
  else if (files.length === 0) message = '没有匹配的改动';

  return (
    <>
      <SearchInput
        aria-label="筛选改动"
        className="mx-2 mb-1"
        onChange={(event) => setFilter(event.target.value)}
        placeholder="筛选改动…"
        value={filter}
      />
      <div
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
        data-slot="project-changes-content"
      >
        <div className="flex items-center justify-between pt-3 pr-1 pb-1 pl-3 text-ui-subhead text-ink-2">
          <span>改动</span>
          <IconButton
            aria-label="刷新改动"
            className="-my-1.5"
            disabled={changes.isFetching}
            onClick={() => {
              void changes.refetch();
              void queryClient.invalidateQueries({
                queryKey: ['review', 'uncommitted-file', projectId],
              });
            }}
            size="xs"
            title="刷新改动"
          >
            <ArrowPathIcon />
          </IconButton>
        </div>
        {summary && summary.warnings.length > 0 && (
          <details className="px-3 pb-1 text-ui-subhead text-ink-2">
            <summary>部分改动未能完整读取</summary>
            {summary.warnings.map((warning) => (
              <p className="wrap-anywhere" key={warning}>
                {warning}
              </p>
            ))}
          </details>
        )}
        {message && (
          <p className="px-3 py-1 text-ui-subhead text-ink-2" role="status">
            {message}
          </p>
        )}
        <ul aria-label="改动文件列表" className="px-1 pb-1">
          {summary &&
            files.map((file) => {
              const tabId = reviewTabId({ kind: 'uncommitted', projectId, path: file.path });
              const newFile =
                file.status === 'added' ? storageJoin(summary.cwd, ...file.path.split('/')) : null;
              const active = newFile === null ? activeTab === tabId : activeFile === newFile;
              const name = basenameOf(file.path);
              const directory = dirnameOf(file.path);
              const icon = fileIconUrl(name);
              return (
                <li key={tabId}>
                  <button
                    aria-current={active || undefined}
                    className={cn(
                      'flex h-7 w-full min-w-0 cursor-default items-center gap-1.5 rounded-chip pr-2 pl-2 text-left text-ui-body outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent',
                      active ? 'bg-selected text-ink' : 'text-ink-2 hover:bg-hover hover:text-ink',
                    )}
                    onClick={() => (newFile === null ? onOpen(tabId) : onOpenFile(newFile))}
                    title={file.path}
                    type="button"
                  >
                    {icon ? (
                      <img alt="" className="size-4 shrink-0" draggable={false} src={icon} />
                    ) : (
                      <DocumentIcon aria-hidden className="size-4 shrink-0 text-ink-2" />
                    )}
                    <span className="min-w-0 truncate">{name}</span>
                    {directory && (
                      <span className="min-w-0 truncate text-ui-subhead text-ink-2">
                        {directory}
                      </span>
                    )}
                    <span className="ml-auto">
                      <ChangeStatus status={file.status} />
                    </span>
                  </button>
                </li>
              );
            })}
        </ul>
      </div>
    </>
  );
}
