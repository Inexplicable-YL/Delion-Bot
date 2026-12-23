import { join, posix } from 'node:path';
import type { ApprovalRequest } from '../../ports';
import { t } from '../../protocol/i18n';
import { targetKey } from '../../remote/transport';
import type { ScopedDirectory } from '../sandbox/mode';
import { sensitiveWrite } from './paths';
import { authorize } from './review';

interface FileChange {
  session: string;
  signal: AbortSignal;
  root: ScopedDirectory;
  key: string;
  operation: 'write' | 'create' | 'edit' | 'mkdir' | 'delete';
  oldText?: string;
  content?: string;
}

export function fileApproval(change: FileChange, ask: boolean) {
  const { root, key, operation, session, signal, oldText, content } = change;
  const local = join(root.host, key);
  const sensitive = sensitiveWrite(root.external ? local : key);
  if (!ask && !sensitive) return;
  const reason = sensitive ? t('core.permission_sensitive_file') : undefined;
  if (root.external) {
    const create = operation === 'create' || operation === 'mkdir';
    const directory = root.host;
    return authorize({
      session,
      signal,
      kind: 'tool',
      reason,
      title: create
        ? t('core.create_new_in_external')
        : operation === 'delete'
          ? t('core.delete_external_files')
          : t('core.modify_external_files'),
      fields: [
        { label: t('core.path'), value: local },
        ...(oldText === undefined ? [] : [{ label: t('core.before'), value: oldText }]),
        ...(content === undefined ? [] : [{ label: t('core.content'), value: content }]),
      ],
      ...(create &&
        !sensitive && {
          grant: {
            keys: [
              'auto-create-entry:' +
                (process.platform === 'win32' ? directory.toLowerCase() : directory),
            ],
            label: t('core.create_a_new_file', { value0: directory }),
          },
        }),
    });
  }
  const action = operation === 'create' ? 'write' : operation;
  const display = (path: string) =>
    root.remote ? root.remote.host + ': ' + posix.join(root.host, path) : join(root.host, path);
  const request: Extract<ApprovalRequest, { kind: 'file' }> = {
    session,
    signal,
    kind: 'file',
    action,
    reason,
    path: display(key),
    oldText,
    content,
  };
  if (!sensitive && action !== 'delete') {
    const executor = root.remote ? targetKey(root.remote) : 'local';
    const parent = posix.dirname(key);
    const verb = {
      write: t('core.write_file'),
      edit: t('core.edit_file'),
      mkdir: t('core.create_folder'),
    }[action];
    request.grant = {
      keys: ['file-operation:' + JSON.stringify([executor, root.host, key, action])],
      label: verb + ' ' + request.path,
      directory: {
        key: 'directory-operation:' + JSON.stringify([executor, root.host, parent, action]),
        label: t('core.in_direct_entries_only', { value0: display(parent), value1: verb }),
      },
    };
  }
  return authorize(request, undefined, action === 'write' || action === 'edit');
}
