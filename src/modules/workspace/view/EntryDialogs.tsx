import { useState, type ComponentType } from 'react';
import { CloudIcon as Cloud, FolderOpenIcon as FolderOpen } from '@heroicons/react/24/outline';
import { Button } from '../../../ui/Button';
import { Input } from '../../../ui/Input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import type { WorkspaceEntry } from '../contract';
import { parseRemoteNodeId } from '../../../core/protocol/remote';
import { workspaceClient } from './client';
import { useWorkspaceStore } from './store';
import { updateEntry, type EntryAction } from './entry-actions';
import { useWorkspaceHost } from './WorkspaceHost';
import { ErrorText } from '../../../ui/Alert';
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '../../../ui/Dialog';
import { Field } from '../../../ui/Field';
import { errorMessage } from '../../../core/protocol/contract';

export interface RemoteProjectDialogProps {
  open: boolean;
  onClose: () => void;
  onImported: (projectId: string) => void;
}

const ROOT_SELECT_VALUE = '__root__';

export interface EntryDialogRequest {
  action: EntryAction;
  id: string | null;
  ids?: string[];
  text?: string;
  initialTarget?: string;
}

const titles: Partial<Record<EntryDialogRequest['action'], string>> = {
  folder: '新建文件夹',
  project: '新建项目',
  note: '新建文件',
  rename: '重命名',
  move: '移动到',
};

export function workspaceEntryTitle(key: string, draftTitle?: string): string {
  const { workspace } = useWorkspaceStore.getState();
  const remote = parseRemoteNodeId(key);
  if (remote) return remote.path.slice(remote.path.lastIndexOf('/') + 1);
  return (
    workspace.entries.find((e) => e.id === key)?.name ??
    draftTitle ??
    (/[\\/]/.test(key)
      ? key.slice(Math.max(key.lastIndexOf('/'), key.lastIndexOf('\\')) + 1) || key
      : '资料')
  );
}

export function EntryDialogs({
  request,
  onClose,
  onCreated,
  onRemoved,
  onOpenProject,
  remoteProjectDialog: RemoteProjectDialog,
}: {
  request: EntryDialogRequest | null;
  onClose: () => void;
  onCreated?: (entry: WorkspaceEntry) => void;
  onRemoved?: (liveIds: Set<string>) => void;
  onOpenProject?: (id: string) => void;
  remoteProjectDialog?: ComponentType<RemoteProjectDialogProps>;
}) {
  const host = useWorkspaceHost();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const nameOf = (next: EntryDialogRequest | null) =>
    next?.action === 'rename'
      ? (useWorkspaceStore.getState().workspace.entries.find((e) => e.id === next.id)?.name ?? '')
      : next?.action === 'note' && next.text !== undefined
        ? '新笔记.md'
        : '';
  const [shownRequest, setShownRequest] = useState(request);
  const [name, setName] = useState(() => nameOf(request));
  const [target, setTarget] = useState(request?.initialTarget ?? '');
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [wizard, setWizard] = useState(false);
  const subjects = request?.ids ?? (request?.id ? [request.id] : []);
  const removalLabel = subjects.some((id) =>
    workspace.entries.some((entry) => entry.id === id && entry.kind === 'project'),
  )
    ? '移除'
    : '移动到回收站';

  if (request !== shownRequest) {
    setShownRequest(request);
    setName(nameOf(request));
    setTarget(request?.initialTarget ?? '');
    setModalError(null);
  }

  const pathName = (entry: WorkspaceEntry): string => {
    const names = [entry.name];
    let parent = workspace.entries.find((e) => e.id === entry.parentId);
    while (parent) {
      names.unshift(parent.name);
      parent = workspace.entries.find((e) => e.id === parent!.parentId);
    }
    return names.join(' / ');
  };

  const importFolder = async () => {
    if (!window.delionBot || busy) return;
    setBusy(true);
    setModalError(null);
    const importAndOpen = async () => {
      const created = await workspaceClient.importProjectFolder();
      if (!created) return;
      await useWorkspaceStore.getState().refresh();
      onClose();
      onOpenProject?.(created.id);
      onCreated?.(created);
    };
    try {
      await importAndOpen();
    } catch (error) {
      setModalError(errorMessage(error));
    }
    setBusy(false);
  };

  const submit = async () => {
    if (!request || !window.delionBot) return;
    if (request.action === 'promote' || request.action === 'import') return;
    setBusy(true);
    setModalError(null);
    const save = async () => {
      let created: WorkspaceEntry | undefined;
      if (request.action === 'rename') await updateEntry(request.id!, { name }, host);
      else if (request.action === 'move')
        for (const id of subjects) await updateEntry(id, { parentId: target || null }, host);
      else if (request.action === 'remove') {
        for (const id of subjects) await workspaceClient.remove(id);
        const remaining = (await workspaceClient.state()).entries;
        onRemoved?.(new Set(remaining.map((e) => e.id)));
      } else if (
        request.action === 'folder' ||
        request.action === 'project' ||
        request.action === 'note'
      )
        created = await workspaceClient.create({
          name,
          parentId: request.id,
          kind: request.action === 'note' ? 'file' : request.action,
          text: request.text,
        });
      await useWorkspaceStore.getState().refresh();
      onClose();
      if (created) {
        if (created.kind === 'project') onOpenProject?.(created.id);
        onCreated?.(created);
      }
    };
    try {
      await save();
    } catch (error) {
      setModalError(errorMessage(error));
      if (subjects.length > 1) await useWorkspaceStore.getState().refresh();
    }
    setBusy(false);
  };

  const removalOf = (entry: WorkspaceEntry | undefined) =>
    entry?.kind === 'project'
      ? entry.remoteId
        ? '从 Delion Bot 移除项目并删除其全部聊天记录；远端目录与文件保留。'
        : '从 Delion Bot 移除项目并删除其全部聊天记录；目录与文件保留。'
      : '将文件或文件夹移至系统回收站。';
  const removal =
    subjects.length > 1
      ? `将选中的 ${subjects.length} 项${removalLabel}。${[
          ...new Set(
            subjects.map((id) => removalOf(workspace.entries.find((entry) => entry.id === id))),
          ),
        ].join('')}`
      : removalOf(workspace.entries.find((entry) => entry.id === request?.id));

  if (request?.action === 'remove')
    return (
      <ConfirmDialog
        busy={busy}
        confirmLabel={removalLabel}
        description={removal}
        destructive
        error={modalError}
        onConfirm={() => void submit()}
        onOpenChange={(open) => !open && !busy && onClose()}
        open
        title={`${removalLabel}？`}
      />
    );

  return (
    <Dialog
      open={request !== null && !wizard}
      onOpenChange={(value) => {
        if (!value && !busy) onClose();
      }}
    >
      <DialogContent>
        <DialogTitle>{request ? (titles[request.action] ?? '') : ''}</DialogTitle>
        <DialogDescription>
          {request?.action === 'note'
            ? '文件名原样使用，笔记请以 .md 结尾；可用 / 写子路径，如 研究/会议记录.md。'
            : request?.action === 'project'
              ? '新建空项目，或导入电脑上已有的文件夹。'
              : '按自己的主题组织内容。'}
        </DialogDescription>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          className="mt-4 grid gap-4"
        >
          {request?.action === 'move' && (
            <div className="grid gap-2 text-ui-body">
              位置
              <Select
                onValueChange={(value) => setTarget(value === ROOT_SELECT_VALUE ? '' : value)}
                value={target || ROOT_SELECT_VALUE}
              >
                <SelectTrigger aria-label="目标文件夹" className="w-full">
                  <SelectValue placeholder="选择项目" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ROOT_SELECT_VALUE}>我的内容</SelectItem>
                  {workspace.entries
                    .filter(
                      (e) =>
                        (e.kind === 'folder' || e.kind === 'project') && !subjects.includes(e.id),
                    )
                    .map((e) => (
                      <SelectItem key={e.id} value={e.id}>
                        {pathName(e)}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {request && request.action !== 'move' && (
            <Field label="名称">
              <Input
                autoFocus
                autoComplete="off"
                aria-label="名称"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
          )}
          {request?.action === 'project' && (
            <div className="grid gap-2">
              <div aria-hidden="true" className="flex items-center gap-3 text-ui-subhead">
                <span className="h-px flex-1 bg-line" />
                <span className="text-ink-2">或</span>
                <span className="h-px flex-1 bg-line" />
              </div>
              <Button
                disabled={busy}
                onClick={() => void importFolder()}
                type="button"
                variant="secondary"
              >
                <FolderOpen />
                导入已有文件夹
              </Button>
              <Button
                disabled={busy}
                onClick={() => setWizard(true)}
                type="button"
                variant="secondary"
              >
                <Cloud />
                新建远程项目
              </Button>
            </div>
          )}
          {modalError && <ErrorText>{modalError}</ErrorText>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? '处理中…' : '确定'}
            </Button>
          </div>
        </form>
      </DialogContent>
      {RemoteProjectDialog && (
        <RemoteProjectDialog
          open={wizard}
          onClose={() => setWizard(false)}
          onImported={(projectId) => {
            setWizard(false);
            onClose();
            onOpenProject?.(projectId);
          }}
        />
      )}
    </Dialog>
  );
}
