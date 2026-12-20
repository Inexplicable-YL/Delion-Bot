import { t as i18nT } from '../../../core/protocol/i18n';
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
  folder: 'workspace.new_folder',
  project: 'workspace.new_project',
  note: 'workspace.new_file',
  rename: 'workspace.rename',
  move: 'workspace.move_to',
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
      : i18nT('workspace.information'))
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
        ? i18nT('workspace.new_notes_md')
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
    ? i18nT('workspace.remove')
    : i18nT('workspace.move_to_trash');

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
    if (!window.nisyro || busy) return;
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
    if (!request || !window.nisyro) return;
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
        ? i18nT('workspace.removes_the_project_from')
        : i18nT('workspace.remove_the_project_from')
      : i18nT('workspace.move_the_file_or');

  const removal =
    subjects.length > 1
      ? i18nT('workspace.the_item_will_be', {
          value0: subjects.length,
          value1: removalLabel,
          value2: [
            ...new Set(
              subjects.map((id) => removalOf(workspace.entries.find((entry) => entry.id === id))),
            ),
          ].join(''),
        })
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
        <DialogTitle>{request ? i18nT(titles[request.action] ?? '') : ''}</DialogTitle>
        <DialogDescription>
          {request?.action === 'note'
            ? i18nT('workspace.use_the_file_name')
            : request?.action === 'project'
              ? i18nT('workspace.create_a_new_empty')
              : i18nT('workspace.organize_content_by_your')}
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
              {i18nT('workspace.location')}

              <Select
                onValueChange={(value) => setTarget(value === ROOT_SELECT_VALUE ? '' : value)}
                value={target || ROOT_SELECT_VALUE}
              >
                <SelectTrigger aria-label={i18nT('workspace.target_folder')} className="w-full">
                  <SelectValue placeholder={i18nT('workspace.select_item')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ROOT_SELECT_VALUE}>{i18nT('workspace.my_content')}</SelectItem>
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
            <Field label={i18nT('workspace.name')}>
              <Input
                autoFocus
                autoComplete="off"
                aria-label={i18nT('workspace.name')}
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
                <span className="text-ink-2">{i18nT('workspace.or')}</span>
                <span className="h-px flex-1 bg-line" />
              </div>
              <Button
                disabled={busy}
                onClick={() => void importFolder()}
                type="button"
                variant="secondary"
              >
                <FolderOpen />
                {i18nT('workspace.import_existing_folder')}
              </Button>
              <Button
                disabled={busy}
                onClick={() => setWizard(true)}
                type="button"
                variant="secondary"
              >
                <Cloud />
                {i18nT('workspace.new_remote_project')}
              </Button>
            </div>
          )}
          {modalError && <ErrorText>{modalError}</ErrorText>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {i18nT('workspace.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? i18nT('workspace.processing') : i18nT('workspace.ok')}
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
