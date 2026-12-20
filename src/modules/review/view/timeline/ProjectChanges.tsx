import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowPathIcon, DocumentIcon } from '@heroicons/react/24/outline';
import type { TabId } from '../../../../core/protocol/workbench';
import { errorMessage } from '../../../../core/protocol/contract';
import { cn } from '../../../../ui/cn';
import { BranchIcon } from '../../../../ui/BranchIcon';
import { IconButton } from '../../../../ui/IconButton';
import { SearchInput } from '../../../../ui/SearchInput';
import { storageJoin, workspaceClient } from '../../../workspace/view';
import { fileIconUrl } from '../../../../ui/file-icon-url';
import { projectChangesQuery } from '../queries';
import { reviewTabId } from '../tab/tab-id';
import { STATUS_TEXT, basenameOf, dirnameOf } from '../file-paths';
import { ProjectGraph } from './ProjectGraph';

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
      title={i18nT(STATUS_TEXT[status])}
    >
      <span aria-hidden="true">{letter}</span>
      <span className="sr-only">{i18nT(STATUS_TEXT[status])}</span>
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
  const branch = useQuery({
    queryKey: ['workspace', 'branch', projectId],
    queryFn: () => workspaceClient.projectBranch(projectId),
    enabled: Boolean(summary?.available && window.nisyro),
    refetchInterval: 10_000,
  });
  const branchName =
    branch.data ??
    (branch.data === null && summary?.head ? `HEAD · ${summary.head.slice(0, 7)}` : null);
  const refreshGraph = () => {
    void branch.refetch();
    void queryClient.invalidateQueries({ queryKey: ['review', 'projectGraph', projectId] });
  };
  const refreshChanges = () => {
    void changes.refetch();
    if (summary?.available) refreshGraph();
    void queryClient.invalidateQueries({ queryKey: ['review', 'uncommitted-file', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['review', 'projectTimeline', projectId] });
  };
  const query = filter.trim().toLowerCase();
  const files = summary?.files.filter((file) => file.path.toLowerCase().includes(query)) ?? [];
  let message: string | null = null;
  if (changes.error) message = errorMessage(changes.error);
  else if (!summary) message = i18nT('review.reading_changes');
  else if (!summary.available)
    message =
      summary.reason === 'git-unavailable'
        ? i18nT('review.git_command_not_found')
        : i18nT('review.this_directory_is_not');
  else if (summary.files.length === 0)
    message = summary.warnings.length
      ? i18nT('review.unable_to_confirm_if')
      : i18nT('review.no_uncommitted_changes');
  else if (files.length === 0) message = i18nT('review.no_matching_changes');

  return (
    <>
      <SearchInput
        aria-label={i18nT('review.filter_changes')}
        className="mx-2 mb-1"
        onChange={(event) => setFilter(event.target.value)}
        placeholder={i18nT('review.filter_changes_2')}
        value={filter}
      />
      <div className="flex shrink-0 items-center gap-1.5 py-1 pr-2 pl-3 text-ink-2">
        <h2 className="shrink-0 text-ui-callout text-ink">{i18nT('review.changes')}</h2>
        {summary?.available && branchName && (
          <span
            className="flex min-w-0 items-center gap-1 text-ui-callout text-ink"
            title={branchName}
          >
            <BranchIcon className="size-4 shrink-0" />
            <span className="truncate">{branchName}</span>
          </span>
        )}
        <span className="ml-auto text-ui-subhead tabular-nums">
          {summary?.available && summary.files.length > 0 && summary.files.length}
        </span>
        <IconButton
          aria-label={i18nT('review.refresh_changes')}
          disabled={changes.isFetching}
          onClick={refreshChanges}
          size="xs"
          title={i18nT('review.refresh_changes')}
        >
          <ArrowPathIcon />
        </IconButton>
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
        data-slot="project-changes-content"
      >
        {summary && summary.warnings.length > 0 && (
          <details className="px-3 pb-1 text-ui-subhead text-ink-2">
            <summary>{i18nT('review.some_changes_could_not')}</summary>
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
        <ul aria-label={i18nT('review.change_file_list')} className="px-1 pb-1">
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
      {summary?.available && (
        <ProjectGraph
          activeTab={activeTab}
          key={projectId}
          onOpen={onOpen}
          onRefresh={refreshChanges}
          projectId={projectId}
        />
      )}
    </>
  );
}
