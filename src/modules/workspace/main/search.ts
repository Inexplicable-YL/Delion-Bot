import { t as i18nT } from '../../../core/protocol/i18n';
import { likePattern, type SearchProvider } from '../../search';
import { hostPorts } from '../../../core/ports';

export const projectSearch: SearchProvider = {
  id: 'project',
  label: 'workspace.local_project',
  icon: 'folder',
  search(query, limit) {
    const filter = query ? "AND name LIKE ? ESCAPE '!'" : '';
    const rows = hostPorts()
      .database()
      .prepare(
        `SELECT id, name FROM workspace_entries WHERE kind='project' ${filter} ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(...(query ? [likePattern(query)] : []), limit) as { id: string; name: string }[];
    return rows.map((row) => ({
      id: row.id,
      title: row.name,
      subtitle: null,
      target: { page: 'projects', entryId: row.id },
    }));
  },
};

export const chatSearch: SearchProvider = {
  id: 'chat',
  label: 'workspace.chat_conversation',
  icon: 'message',
  search(query, limit) {
    const filter = query ? "AND sessions.title LIKE ? ESCAPE '!'" : '';
    const rows = hostPorts()
      .database()
      .prepare(i18nT('workspace.select_sessions_id_sessions', { value0: filter }))
      .all(...(query ? [likePattern(query)] : []), limit) as {
      id: string;
      projectId: string | null;
      title: string;
      projectName: string;
      archived: number;
    }[];
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      subtitle: row.projectName,
      archived: Boolean(row.archived),
      target: { page: 'chat', projectId: row.projectId, sessionId: row.id },
    }));
  },
};
