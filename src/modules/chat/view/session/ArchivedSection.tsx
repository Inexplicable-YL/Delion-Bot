import { getLocale, t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderIcon as Folder, TrashIcon as Trash2 } from '@heroicons/react/24/outline';
import type { ChatSessionSummary } from '../../../../core/protocol/agent';
import { chatClient } from '../client';
import { Button } from '../../../../ui/Button';
import { SearchInput } from '../../../../ui/SearchInput';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../../ui/Select';
import { useWorkspaceStore } from '../../../workspace/view';
import { showToast } from '../../../../ui/Toast';
import { refreshSessionLists, useSessions, updateSession } from './sessions';
import { SectionHeader } from '../../../../ui/SectionHeader';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { Callout, ErrorText } from '../../../../ui/Alert';
import { errorMessage } from '../../../../core/protocol/contract';

const allProjects = '__all__';
const generalProject = '__general__';

type Group = { id: string | null; name: string; sessions: ChatSessionSummary[] };

export function ArchivedSection() {
  const queryClient = useQueryClient();
  const archived = useQuery({
    queryKey: ['chat', 'archived'],
    queryFn: () => chatClient.archived(),
  });
  const sessions = archived.data;
  const [query, setQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState(allProjects);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: 'one'; id: string } | { kind: 'all' } | null>(
    null,
  );
  const entries = useWorkspaceStore((state) => state.workspace.entries);

  const reload = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['chat', 'archived'] }),
      queryClient.invalidateQueries({ queryKey: ['chat', 'session-search'] }),
    ]);

  const projectName = (id: string | null) =>
    (id ? entries.find((entry) => entry.id === id)?.name : null) ?? i18nT('chat.general_chats');

  const keyword = query.trim().toLowerCase();
  const filtered = (sessions ?? []).filter(
    (session) =>
      (projectFilter === allProjects || (session.projectId ?? generalProject) === projectFilter) &&
      (!keyword || session.title.toLowerCase().includes(keyword)),
  );
  const byProject = new Map<string, Group>();
  for (const session of filtered) {
    const id = session.projectId ?? null;
    const key = id ?? '';
    const group = byProject.get(key);
    if (group) group.sessions.push(session);
    else byProject.set(key, { id, name: projectName(id), sessions: [session] });
  }
  const groups = [...byProject.values()];

  const change = async (id: string, remove: boolean) => {
    if (busy || !window.nisyro) return;
    setBusy(true);
    try {
      if (remove) {
        await chatClient.remove(id);
        useSessions.getState().forgetSession(id);
      } else await updateSession(id, { archived: false });
      await reload();
      await refreshSessionLists();
      setConfirm(null);
    } catch (cause) {
      showToast({
        variant: 'error',
        title: remove ? i18nT('chat.delete_failed') : i18nT('chat.restore_failed'),
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  const removeAll = async () => {
    if (busy || !window.nisyro || !sessions?.length) return;
    setBusy(true);
    const removeEach = async () => {
      for (const session of sessions) {
        await chatClient.remove(session.id);
        useSessions.getState().forgetSession(session.id);
      }
    };
    try {
      await removeEach();
      await reload();
      await refreshSessionLists();
      setConfirm(null);
    } catch (cause) {
      showToast({
        variant: 'error',
        title: i18nT('chat.delete_failed'),
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  const projectOptions = (sessions ?? []).reduce<Array<{ id: string; name: string }>>(
    (options, session) => {
      const id = session.projectId ?? generalProject;
      if (!options.some((option) => option.id === id))
        options.push({ id, name: projectName(session.projectId ?? null) });
      return options;
    },
    [],
  );

  return (
    <div className="grid gap-10">
      <SectionHeader title={i18nT('chat.archived_conversation')} />
      {!window.nisyro ? (
        <p className="text-ui-body text-ink-2">
          {i18nT('chat.archived_conversation_management_is')}
        </p>
      ) : (
        <>
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput
                aria-label={i18nT('chat.search_archived_conversations')}
                className="min-w-52 flex-1"
                onChange={(event) => setQuery(event.target.value)}
                placeholder={i18nT('chat.search_archived_conversations')}
                value={query}
              />
              <Select onValueChange={setProjectFilter} value={projectFilter}>
                <SelectTrigger
                  aria-label={i18nT('chat.filter_by_project')}
                  className="text-ui-body"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={allProjects}>{i18nT('chat.all_projects')}</SelectItem>
                  {projectOptions.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                disabled={busy || !sessions?.length}
                onClick={() => setConfirm(confirm?.kind === 'all' ? null : { kind: 'all' })}
                size="sm"
                variant="ghost"
              >
                <Trash2 />
                {i18nT('chat.delete_all')}
              </Button>
            </div>
            {confirm?.kind === 'all' && (
              <Callout
                action={
                  <div className="flex items-center gap-2">
                    <Button
                      disabled={busy}
                      onClick={() => void removeAll()}
                      size="sm"
                      variant="destructive"
                    >
                      {i18nT('chat.confirm_all_deletion')}
                    </Button>
                    <Button onClick={() => setConfirm(null)} size="sm" variant="ghost">
                      {i18nT('chat.cancel')}
                    </Button>
                  </div>
                }
              >
                {i18nT('chat.delete_all_permanently')}
                {sessions?.length ?? 0}
                {i18nT('chat.archived_conversation_this_action')}
              </Callout>
            )}
            {archived.error && <ErrorText>{errorMessage(archived.error)}</ErrorText>}
            {sessions && sessions.length === 0 && (
              <SettingsGroup>
                <p className="py-3.5 text-ui-body text-ink-2">
                  {i18nT('chat.no_archived_conversations')}
                </p>
              </SettingsGroup>
            )}
            {sessions && sessions.length > 0 && groups.length === 0 && (
              <SettingsGroup>
                <p className="py-3.5 text-ui-body text-ink-2">
                  {i18nT('chat.no_matching_archived_conversations')}
                </p>
              </SettingsGroup>
            )}
          </div>
          <div className="grid gap-8">
            {groups.map((group) => (
              <SettingsGroup
                key={group.id ?? 'general'}
                title={
                  <span className="flex items-center gap-2">
                    <Folder aria-hidden="true" className="size-4 shrink-0 text-ink-2" />
                    <span className="truncate">{group.name}</span>
                    <span className="shrink-0 text-ui-subhead text-ink-2">
                      {group.sessions.length}
                      {i18nT('chat.article')}
                    </span>
                  </span>
                }
              >
                <ul className="grid">
                  {group.sessions.map((session) => (
                    <li
                      className="flex items-center justify-between gap-3 border-b py-3 last:border-0"
                      key={session.id}
                    >
                      <div className="grid min-w-0 gap-0.5">
                        <span className="truncate text-ui-body" title={session.title}>
                          {session.title || i18nT('chat.new_chat')}
                        </span>
                        <span className="text-ui-subhead text-ink-2">
                          {new Date(session.updatedAt).toLocaleString(getLocale())}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {confirm?.kind === 'one' && confirm.id === session.id ? (
                          <>
                            <Button
                              disabled={busy}
                              onClick={() => void change(session.id, true)}
                              size="sm"
                              variant="destructive"
                            >
                              {i18nT('chat.confirm_permanent_deletion')}
                            </Button>
                            <Button onClick={() => setConfirm(null)} size="sm" variant="ghost">
                              {i18nT('chat.cancel')}
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              disabled={busy}
                              onClick={() => void change(session.id, false)}
                              size="sm"
                              variant="secondary"
                            >
                              {i18nT('chat.restore')}
                            </Button>
                            <Button
                              aria-label={i18nT('chat.permanently_delete', {
                                value0: session.title,
                              })}
                              disabled={busy}
                              onClick={() => setConfirm({ kind: 'one', id: session.id })}
                              size="icon-sm"
                              title={i18nT('chat.delete_permanently')}
                              variant="ghost"
                            >
                              <Trash2 />
                            </Button>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </SettingsGroup>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
