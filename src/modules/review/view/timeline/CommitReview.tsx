import { useQuery } from '@tanstack/react-query';
import { DocumentIcon } from '@heroicons/react/24/outline';
import { errorMessage } from '../../../../core/protocol/contract';
import { Button } from '../../../../ui/Button';
import { cn } from '../../../../ui/cn';
import { Spinner } from '../../../../ui/Spinner';
import { fileIconUrl } from '../../../../ui/file-icon-url';
import { Centered } from '../Centered';
import { basenameOf, dirnameOf } from '../file-paths';
import { projectCommitQuery } from '../queries';
import { useReviewHost } from '../ReviewHost';
import { reviewTabId } from '../tab/tab-id';
import { timelineTimeFormat } from './TimelineSection';

const STATUS_MARK = {
  added: { letter: 'A', label: '新增', color: 'text-success' },
  modified: { letter: 'M', label: '修改', color: 'text-warning' },
  deleted: { letter: 'D', label: '删除', color: 'text-danger' },
  renamed: { letter: 'R', label: '重命名', color: 'text-success' },
} as const;

export function CommitReview({
  projectId,
  hash,
  base,
}: {
  projectId: string;
  hash: string;
  base?: string;
}) {
  const { open } = useReviewHost();
  const { data, error, refetch } = useQuery(projectCommitQuery(projectId, hash, true, base));
  if (error)
    return (
      <Centered role="alert">
        <div className="min-w-0 text-left">
          <p className="break-words">{errorMessage(error)}</p>
          <Button variant="ghost" onClick={() => void refetch()}>
            重试
          </Button>
        </div>
      </Centered>
    );
  if (!data)
    return (
      <Centered role="status">
        <Spinner className="mr-2" />
        正在打开…
      </Centered>
    );
  const { commit, files } = data;
  const [title = '', ...body] = commit.message.split('\n');
  const description = body.join('\n').trim();
  return (
    <section
      aria-label={`提交 ${commit.hash.slice(0, 8)}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto"
    >
      <header className="border-b border-line px-5 py-4">
        <h1 className="text-ui-title-3 wrap-anywhere text-ink">
          {base ? `${base.slice(0, 8)} → ${hash.slice(0, 8)} · ${title}` : title}
        </h1>
        <p className="mt-1 text-ui-subhead text-ink-2">
          {commit.author} ·{' '}
          <time dateTime={commit.at}>{timelineTimeFormat.format(Date.parse(commit.at))}</time> ·{' '}
          <span className="tabular-nums">{commit.hash.slice(0, 8)}</span>
        </p>
        {description && (
          <p className="mt-3 whitespace-pre-wrap wrap-anywhere text-ui-callout text-ink">
            {description}
          </p>
        )}
      </header>
      {files.length === 0 ? (
        <Centered>{base ? '两个版本没有文件差异' : '这个提交没有改动文件'}</Centered>
      ) : (
        <ul aria-label="提交中的文件" className="p-2">
          {files.map((file) => {
            const name = basenameOf(file.path);
            const directory = dirnameOf(file.path);
            const icon = fileIconUrl(name);
            const status = STATUS_MARK[file.status];
            return (
              <li key={file.path}>
                <button
                  className="flex h-7 w-full min-w-0 cursor-default items-center gap-1.5 rounded-chip px-2 text-left text-ui-body text-ink-2 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
                  onClick={() =>
                    open(
                      reviewTabId({
                        kind: 'commit-file',
                        base,
                        projectId,
                        hash,
                        path: file.path,
                        ...(file.oldPath && { oldPath: file.oldPath }),
                      }),
                    )
                  }
                  title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                  type="button"
                >
                  {icon ? (
                    <img alt="" className="size-4 shrink-0" draggable={false} src={icon} />
                  ) : (
                    <DocumentIcon aria-hidden className="size-4 shrink-0 text-ink-2" />
                  )}
                  <span className="min-w-0 truncate">{name}</span>
                  {directory && (
                    <span className="min-w-0 truncate text-ui-subhead text-ink-2">{directory}</span>
                  )}
                  <span
                    className={cn('ml-auto shrink-0 text-ui-subhead font-semibold', status.color)}
                    title={status.label}
                  >
                    <span aria-hidden="true">{status.letter}</span>
                    <span className="sr-only">{status.label}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
