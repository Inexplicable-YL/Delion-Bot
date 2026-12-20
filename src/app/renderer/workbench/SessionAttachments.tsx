import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  ArrowDownTrayIcon,
  ArrowTopRightOnSquareIcon,
  Bars3BottomRightIcon,
  ChatBubbleLeftIcon,
  EllipsisHorizontalIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import { addChatUploadToDraft, chatClient, removeChatUpload } from '../../../modules/chat/view';
import { localPathsOf, workspaceClient } from '../../../modules/workspace/view';
import { errorMessage } from '../../../core/protocol/contract';
import { Explorer } from '../../../ui/Explorer';
import { ErrorText } from '../../../ui/Alert';
import { cn } from '../../../ui/cn';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { IconButton } from '../../../ui/IconButton';
import { ConfirmDialog } from '../../../ui/Dialog';
import { SidebarCreateButton, SidebarSection } from '../../../ui/SidebarSection';
import { showToast } from '../../../ui/Toast';
import { useLocalReferenceFiles } from '../navigation/remote-references';
import { t } from '../../../core/protocol/i18n';

export function SessionAttachments({
  directory,
  sessionId,
  query,
  selected,
  onSelect,
  onActivate,
  onOpenToSide,
  onAddedToChat,
}: {
  directory: string;
  sessionId: string;
  query: string;
  selected: string | null;
  onSelect: (key: string) => void;
  onActivate: (key: string) => void;
  onOpenToSide: (key: string) => void;
  onAddedToChat: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const files = useLocalReferenceFiles(directory);
  const remove = useMutation({
    mutationFn: (path: string) => removeChatUpload({ sessionId, path }),
    onSuccess: () => {
      setRemoving(null);
      void files.refetch();
    },
    onError: (error) =>
      showToast({
        variant: 'error',
        title: t('shell.couldn_t_move_to'),
        description: errorMessage(error),
      }),
  });
  const upload = useMutation({
    mutationFn: (paths: string[] | undefined) => chatClient.uploadAttachments({ sessionId, paths }),
    networkMode: 'always',
    onSuccess: async (paths) => {
      if (!paths.length) return;
      void files.refetch();
      let added = false;
      let failure: string | undefined;
      for (const path of paths) {
        try {
          await addChatUploadToDraft(sessionId, path);
          added = true;
        } catch (error) {
          failure ??= errorMessage(error);
        }
      }
      if (added) onAddedToChat();
      if (failure)
        showToast({
          variant: 'error',
          title: added ? t('shell.some_attachments_weren_t') : t('shell.couldn_t_add_attachment'),
          description: failure,
        });
    },
    onError: (error) =>
      showToast({
        variant: 'error',
        title: t('shell.attachment_upload_failed'),
        description: errorMessage(error),
      }),
  });
  const addToChat = useMutation({
    mutationFn: (path: string) => addChatUploadToDraft(sessionId, path),
    onSuccess: onAddedToChat,
    onError: (error) =>
      showToast({
        variant: 'error',
        title: t('shell.couldn_t_add_attachment'),
        description: errorMessage(error),
      }),
  });
  const term = query.trim().toLocaleLowerCase();
  const hasAttachments = (files.data?.length ?? 0) > 0;
  const items = (files.data ?? [])
    .filter((file) => file.name.toLocaleLowerCase().includes(term))
    .map((file) => ({ id: file.path ?? file.id, name: file.name, parentId: null, readOnly: true }));

  return (
    <SidebarSection
      headerClassName="mx-1"
      title={t('shell.attachments')}
      className={cn(dragging && 'bg-accent-tint')}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        const paths = localPathsOf(Array.from(event.dataTransfer.files));
        if (paths.length) upload.mutate(paths);
      }}
      action={
        hasAttachments && (
          <IconButton
            aria-label={t('shell.upload_attachments')}
            onClick={() => upload.mutate(undefined)}
            size="sm"
            title={t('shell.upload_attachments')}
          >
            <PlusIcon />
          </IconButton>
        )
      }
    >
      {files.isError && <ErrorText className="px-3 py-1">{errorMessage(files.error)}</ErrorText>}
      {files.isLoading && (
        <p className="px-3 py-1 text-ui-subhead text-ink-2" role="status">
          {t('shell.loading_attachments')}
        </p>
      )}
      {!files.isLoading && !hasAttachments && (
        <div className="px-1">
          <SidebarCreateButton
            aria-label={t('shell.upload_attachments')}
            onClick={() => upload.mutate(undefined)}
          >
            {t('shell.upload_attachments')}
          </SidebarCreateButton>
        </div>
      )}
      {items.length > 0 && (
        <Explorer
          comfortable
          actions={(item) => (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton aria-label={t('shell.actions_for', { name: item.name })} size="sm">
                  <EllipsisHorizontalIcon />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => onOpenToSide(item.id)}>
                  <Bars3BottomRightIcon />
                  {t('shell.open_to_the_side')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() =>
                    void workspaceClient.openFile(item.id).catch((error: unknown) =>
                      showToast({
                        variant: 'error',
                        title: t('shell.open_failed'),
                        description: errorMessage(error),
                      }),
                    )
                  }
                >
                  <ArrowTopRightOnSquareIcon />
                  {t('shell.open_with_default_app')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={addToChat.isPending}
                  onSelect={() => addToChat.mutate(item.id)}
                >
                  <ChatBubbleLeftIcon />
                  {t('shell.add_to_chat')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() =>
                    void workspaceClient.downloadFile(item.id).catch((error: unknown) =>
                      showToast({
                        variant: 'error',
                        title: t('shell.download_failed'),
                        description: errorMessage(error),
                      }),
                    )
                  }
                >
                  <ArrowDownTrayIcon />
                  {t('shell.download')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setRemoving(item)} variant="destructive">
                  <TrashIcon />
                  {t('shell.move_to_trash')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          expanded={[]}
          items={items}
          label={t('shell.attachments')}
          onActivate={onActivate}
          onExpand={() => {}}
          onOpenToSide={onOpenToSide}
          onSelect={onSelect}
          selected={selected}
          sortItems
        />
      )}
      <ConfirmDialog
        busy={remove.isPending}
        confirmLabel={t('shell.move_to_trash')}
        description={
          removing
            ? t('shell.the_imported_copy_of', {
                name: removing.name,
              })
            : ''
        }
        destructive
        onConfirm={() => removing && remove.mutate(removing.id)}
        onOpenChange={(open) => !open && !remove.isPending && setRemoving(null)}
        open={removing !== null}
        title={t('shell.move_to_trash_2')}
      />
    </SidebarSection>
  );
}
