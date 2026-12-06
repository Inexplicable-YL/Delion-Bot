import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DocumentDuplicateIcon } from '@heroicons/react/24/outline';
import { createClient, errorMessage } from '../../../core/protocol/contract';
import { capabilitiesContract } from '../../../core/protocol/capabilities';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { DownloadProgressRow } from '../../../ui/DownloadProgress';
import { ErrorText } from '../../../ui/Alert';
import { documentClient } from './client';

const capabilities = createClient(
  capabilitiesContract,
  typeof window === 'undefined' ? undefined : window.delionBot?.bridge,
);
const queryKey = ['document', 'skills-dependency'];

export function DocumentSkillsSetup() {
  const queryClient = useQueryClient();
  const install = useMutation({
    mutationFn: () => capabilities.installSkillDependencies('document-skills'),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['capabilities', 'skills'] }),
        queryClient.invalidateQueries({ queryKey: ['onboarding', 'skills'] }),
      ]);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  const status = useQuery({
    queryKey,
    queryFn: () => documentClient.skillsDependency(),
    enabled: Boolean(window.delionBot),
    refetchInterval: (query) =>
      install.isPending || query.state.data?.status === 'installing' ? 1000 : false,
  });
  const cancel = useMutation({
    mutationFn: () => capabilities.cancelSkillInstallation('document-skills'),
  });
  const dependency = status.data;
  const installing = install.isPending || dependency?.status === 'installing';
  const error = install.error ?? cancel.error ?? status.error;

  if (dependency?.status === 'ready' || (!dependency && !error)) return null;

  return (
    <Card variant="surface">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <DocumentDuplicateIcon aria-hidden="true" className="size-5 shrink-0 text-ink-2" />
          <div className="grid min-w-0 gap-1">
            <h2 className="text-ui-headline text-ink">文档编辑</h2>
            <p className="text-ui-subhead text-ink-2">Word、PowerPoint、Excel 和 PDF</p>
            <p className="text-ui-subhead text-ink-2">
              内置 Skills。需自行准备 Python、Node 等运行环境，部分操作需要 LibreOffice。
            </p>
          </div>
        </div>
        <div className="shrink-0">
          <Button
            size="sm"
            variant="outline"
            disabled={!dependency || cancel.isPending}
            onClick={() => (installing ? cancel.mutate() : install.mutate())}
          >
            {installing ? '取消安装' : dependency?.status === 'error' ? '重试安装' : '安装'}
          </Button>
        </div>
      </div>
      {installing && (
        <span role="status" className="mt-2 block text-ui-subhead text-ink-2">
          {dependency?.phase ?? '正在准备安装…'}
        </span>
      )}
      {installing && dependency?.total ? (
        <DownloadProgressRow
          label="document-skills 下载进度"
          received={dependency.received ?? 0}
          total={dependency.total}
        />
      ) : null}
      {error ? (
        <ErrorText className="mt-2">{errorMessage(error)}</ErrorText>
      ) : dependency?.error ? (
        <ErrorText className="mt-2">{dependency.error}</ErrorText>
      ) : null}
    </Card>
  );
}
