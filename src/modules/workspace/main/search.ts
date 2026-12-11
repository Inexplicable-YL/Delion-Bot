import { likePattern, type SearchProvider } from '../../search';
import { hostPorts } from '../../../core/ports';

export const projectSearch: SearchProvider = {
  id: 'project',
  label: '本地项目',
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
  label: '聊天对话',
  icon: 'message',
  search(query, limit) {
    const filter = query ? "AND sessions.title LIKE ? ESCAPE '!'" : '';
    const rows = hostPorts()
      .database()
      .prepare(
        `SELECT sessions.id, sessions.project_id AS projectId, sessions.title, sessions.archived,
           coalesce(project.name, '聊天') AS projectName
         FROM sessions LEFT JOIN workspace_entries AS project
           ON project.id=sessions.project_id AND project.kind='project'
         WHERE sessions.parent_id IS NULL
           AND (sessions.message_count > 0 OR EXISTS (SELECT 1 FROM workspace_settings
             WHERE key='session-commands:' || sessions.id))
           ${filter}
         ORDER BY sessions.updated_at DESC LIMIT ?`,
      )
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
