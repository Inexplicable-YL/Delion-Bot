import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  ArrowDownTrayIcon,
  Bars3BottomRightIcon,
  ChatBubbleLeftIcon,
  EllipsisHorizontalIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import { addChatUploadToDraft, chatClient } from '../../../modules/chat/view';
import { localPathsOf, workspaceClient } from '../../../modules/workspace/view';
import { errorMessage } from '../../../core/protocol/contract';
import { Explorer } from '../../../ui/Explorer';
import { ErrorText } from '../../../ui/Alert';
import { cn } from '../../../ui/cn';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { IconButton } from '../../../ui/IconButton';
import { SidebarCreateButton, SidebarSection } from '../../../ui/SidebarSection';
import { showToast } from '../../../ui/Toast';
import { useLocalReferenceFiles } from '../navigation/remote-references';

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
  const files = useLocalReferenceFiles(directory);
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
          title: added ? '部分附件未加入对话' : '添加附件失败',
          description: failure,
        });
    },
    onError: (error) =>
      showToast({ variant: 'error', title: '上传附件失败', description: errorMessage(error) }),
  });
  const addToChat = useMutation({
    mutationFn: (path: string) => addChatUploadToDraft(sessionId, path),
    onSuccess: onAddedToChat,
    onError: (error) =>
      showToast({ variant: 'error', title: '添加附件失败', description: errorMessage(error) }),
  });
  const term = query.trim().toLocaleLowerCase();
  const hasAttachments = (files.data?.length ?? 0) > 0;
  const items = (files.data ?? [])
    .filter((file) => file.name.toLocaleLowerCase().includes(term))
    .map((file) => ({ id: file.path ?? file.id, name: file.name, parentId: null, readOnly: true }));

  return (
    <SidebarSection
      headerClassName="mx-1"
      title="附件"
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
            aria-label="上传附件"
            onClick={() => upload.mutate(undefined)}
            size="sm"
            title="上传附件"
          >
            <PlusIcon />
          </IconButton>
        )
      }
    >
      {files.isError && <ErrorText className="px-3 py-1">{errorMessage(files.error)}</ErrorText>}
      {files.isLoading && (
        <p className="px-3 py-1 text-ui-subhead text-ink-2" role="status">
          正在读取附件…
        </p>
      )}
      {!files.isLoading && !hasAttachments && (
        <div className="px-1">
          <SidebarCreateButton aria-label="上传附件" onClick={() => upload.mutate(undefined)}>
            上传附件
          </SidebarCreateButton>
        </div>
      )}
      {items.length > 0 && (
        <Explorer
          comfortable
          actions={(item) => (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton aria-label={`${item.name} 的操作`} size="sm">
                  <EllipsisHorizontalIcon />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem
                  disabled={addToChat.isPending}
                  onSelect={() => addToChat.mutate(item.id)}
                >
                  <ChatBubbleLeftIcon />
                  添加到对话
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() =>
                    void workspaceClient.downloadFile(item.id).catch((error: unknown) =>
                      showToast({
                        variant: 'error',
                        title: '下载失败',
                        description: errorMessage(error),
                      }),
                    )
                  }
                >
                  <ArrowDownTrayIcon />
                  下载
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onOpenToSide(item.id)}>
                  <Bars3BottomRightIcon />
                  在侧边打开
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          expanded={[]}
          items={items}
          label="附件"
          onActivate={onActivate}
          onExpand={() => {}}
          onOpenToSide={onOpenToSide}
          onSelect={onSelect}
          selected={selected}
          sortItems
        />
      )}
    </SidebarSection>
  );
}
