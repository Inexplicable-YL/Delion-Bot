import { approvalPreview } from '../../core/agent/permissions/credentials';
import { t } from '../../core/protocol/i18n';
import type { Desktop } from '../../core/ports';
import { requestChatPermission } from '../../modules/chat';
import { workspaceWindow } from './window';

async function requestPermission(
  session: string,
  request: Parameters<typeof requestChatPermission>[1],
  signal: AbortSignal,
) {
  if (signal.aborted) return { approved: false, reason: 'cancelled' } as const;
  const window = workspaceWindow();
  if (!window) return { approved: false, reason: 'unavailable' } as const;
  const closed = new AbortController();
  const abort = () => closed.abort();
  window.once('closed', abort);
  try {
    const preview =
      request.kind === 'plan' || request.kind === 'full'
        ? request
        : { ...request, ...approvalPreview(request.fields, request.reason) };
    return await requestChatPermission(session, preview, AbortSignal.any([signal, closed.signal]));
  } finally {
    window.off('closed', abort);
  }
}

export const approveDesktopRequest: NonNullable<Desktop['approve']> = (request) => {
  const { session, signal, kind: capability } = request;
  if (request.kind === 'full')
    return requestPermission(
      session,
      { capability, kind: 'full', title: t('main.enable_full_access'), fields: [] },
      signal,
    );
  if (request.kind === 'plan')
    return requestPermission(
      session,
      {
        capability,
        kind: 'plan',
        title: t('main.review_plan'),
        fields: [{ label: t('main.plan'), value: request.plan }],
      },
      signal,
    );
  if (request.kind === 'tool') {
    const { title, fields, grant, reason } = request;
    return requestPermission(
      session,
      { capability, kind: 'operation', title, fields, grant, reason },
      signal,
    );
  }
  if (request.kind === 'command') {
    const { command, cwd, remote, sandbox, escalation } = request;
    return requestPermission(
      session,
      {
        capability,
        kind: 'command',
        grant: request.grant,
        reason: request.reason,
        title: escalation ? t('main.run_command_with_expanded') : t('main.run_command'),
        fields: [
          { label: t('main.command'), value: command },
          ...(request.projectScript
            ? [{ label: t('main.permission_project_script'), value: request.projectScript }]
            : []),
          ...(escalation ? [{ label: t('main.reason'), value: escalation.justification }] : []),
          {
            label: t('main.permission_shell'),
            value: t(
              request.background ? 'main.permission_background' : 'main.permission_foreground',
              { value0: request.shell },
            ),
          },
          {
            label: t('main.location'),
            value: remote
              ? `${remote.host}${remote.port ? t('main.port', { port: remote.port }) : ''}`
              : t('main.this_computer'),
          },
          { label: t('main.working_directory'), value: cwd },
          {
            label: t('main.sandbox'),
            value: escalation ? `${sandbox} → ${escalation.mode}` : sandbox,
          },
        ],
      },
      signal,
    );
  }
  const { action, path, oldText, content, grant } = request;
  return requestPermission(
    session,
    {
      capability,
      kind: 'operation',
      title: {
        write: t('main.write_file'),
        edit: t('main.edit_file'),
        mkdir: t('main.create_folder'),
        delete: t('main.delete_file'),
      }[action],
      fields: [
        { label: t('main.path'), value: path },
        ...(oldText === undefined ? [] : [{ label: t('main.before'), value: oldText }]),
        ...(content === undefined ? [] : [{ label: t('main.content'), value: content }]),
      ],
      reason: request.reason,
      grant,
    },
    signal,
  );
};
