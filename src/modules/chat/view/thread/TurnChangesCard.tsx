import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUturnLeftIcon as Undo,
  CodeBracketIcon as CodeXml,
  FolderOpenIcon as FolderOpen,
} from '@heroicons/react/24/outline';
import type { FileChangeSummary } from '../../../../core/protocol/agent';
import { ChangedFile, ChangesCard } from '../../../../ui/agent/Changes';
import { Button } from '../../../../ui/Button';
import { ConfirmDialog } from '../../../../ui/Dialog';
import { showToast } from '../../../../ui/Toast';
import { agentClient, chatClient } from '../client';
import { errorMessage } from '../../../../core/protocol/contract';
import { useChatTabSource } from '../ChatSource';
import { basenameOf, dirnameOf, reviewClient, reviewTabId } from '../../../review/view';

const fileManagerName = window.nisyro?.platform === 'darwin' ? 'Finder' : 'chat.explorer';

function TurnFileRow({
  sessionId,
  turnId,
  file,
  cwd,
}: {
  sessionId: string;
  turnId: string;
  file: FileChangeSummary;
  cwd: string;
}) {
  const { workbench } = useChatTabSource();
  const suffix = file.path.slice(cwd.length);
  const displayPath =
    file.path.startsWith(cwd) && /^[\\/]/.test(suffix)
      ? suffix.slice(1).replaceAll('\\', '/')
      : /^(?:[a-z]:[\\/]|[\\/])/i.test(file.path)
        ? basenameOf(file.path)
        : file.path;
  const fail = (cause: unknown) =>
    showToast({
      variant: 'error',
      title: i18nT('chat.open_failed'),
      description: errorMessage(cause),
    });
  return (
    <ChangedFile
      counts={file.stat ?? undefined}
      deleted={file.status === 'deleted'}
      directory={dirnameOf(displayPath)}
      name={basenameOf(displayPath)}
      onOpen={() => {
        void chatClient
          .locateFile({ sessionId, path: file.path })
          .then((absolute) => workbench.openDocument(absolute, { aside: true }))
          .catch(fail);
      }}
      onReview={() =>
        workbench.open(reviewTabId({ kind: 'turn', sessionId, turnId, path: file.path }), {
          aside: true,
        })
      }
      openWith={[
        {
          key: 'vscode',
          icon: <CodeXml className="text-accent" />,
          label: 'VS Code',
          onSelect: () => void chatClient.openInVsCode({ sessionId, path: file.path }).catch(fail),
        },
        {
          key: 'reveal',
          icon: <FolderOpen />,
          label: fileManagerName,
          onSelect: () => void chatClient.revealFile({ sessionId, path: file.path }).catch(fail),
        },
      ]}
      path={displayPath}
    />
  );
}

function TurnRevertAction({
  sessionId,
  turnId,
  fileCount,
}: {
  sessionId: string;
  turnId: string;
  fileCount: number;
}) {
  const queryClient = useQueryClient();
  const queryKey = ['chat', 'turn-revert', sessionId, turnId];
  const { data: state } = useQuery({
    queryKey,
    queryFn: () => reviewClient.turnRevertState({ sessionId, turnId }),
    enabled: Boolean(window.nisyro),
  });
  const [confirming, setConfirming] = useState(false);
  const revert = useMutation({
    mutationFn: () => reviewClient.revertTurn({ sessionId, turnId }),
    onSuccess: () => queryClient.setQueryData(queryKey, 'reverted'),
    onError: (cause) =>
      showToast({
        variant: 'error',
        title: i18nT('chat.undo_failed'),
        description: errorMessage(cause),
      }),
    onSettled: () => setConfirming(false),
  });
  if (state === 'reverted')
    return <span className="shrink-0 px-2.5 text-ui-body text-ink-2">{i18nT('chat.revoked')}</span>;
  if (state !== 'available') return null;
  return (
    <>
      <Button onClick={() => setConfirming(true)} size="sm" variant="ghost">
        {i18nT('chat.cancel_2')}

        <Undo />
      </Button>
      <ConfirmDialog
        busy={revert.isPending}
        confirmLabel={i18nT('chat.cancel_2')}
        description={i18nT('chat.files_will_be_restored', { value0: fileCount })}
        destructive
        onConfirm={() => revert.mutate()}
        onOpenChange={(open) => {
          if (!open && !revert.isPending) setConfirming(false);
        }}
        open={confirming}
        title={i18nT('chat.undo_this_round_of')}
      />
    </>
  );
}

export function TurnChangesCard({
  sessionId,
  turnId,
  defaultOpen,
}: {
  sessionId: string;
  turnId: string;
  defaultOpen?: boolean;
}) {
  const { data: record } = useQuery({
    queryKey: ['chat', 'turn-changes', sessionId, turnId],
    queryFn: () => agentClient['read-turn-changes']({ sessionId, turnId, includeStats: true }),
  });

  if (!record || record.files.length === 0) return null;

  const total = record.files.reduce(
    (sum, file) => ({
      added: sum.added + (file.stat?.added ?? 0),
      deleted: sum.deleted + (file.stat?.deleted ?? 0),
    }),
    { added: 0, deleted: 0 },
  );
  return (
    <ChangesCard
      action={
        <TurnRevertAction fileCount={record.files.length} sessionId={sessionId} turnId={turnId} />
      }
      counts={total}
      defaultOpen={defaultOpen}
      fileCount={record.files.length}
    >
      {record.files.map((file) => (
        <TurnFileRow
          cwd={record.cwd}
          file={file}
          key={file.path}
          sessionId={sessionId}
          turnId={turnId}
        />
      ))}
    </ChangesCard>
  );
}
