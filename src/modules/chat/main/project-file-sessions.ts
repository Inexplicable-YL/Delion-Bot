import { projectFileEditors } from '../../../core/agent/files/project-history';
import { listSessions } from '../../../core/agent/session/store';
import { hostPorts } from '../../../core/ports';

export async function projectFileSessions({
  projectId,
  path,
  opened,
  selected,
}: {
  projectId: string;
  path: string;
  opened: string[];
  selected?: string;
}) {
  const find = hostPorts()
    .database()
    .prepare(
      `SELECT id, title, updated_at AS updatedAt, parent_id AS parentId
     FROM sessions WHERE project_id = ? AND id = ? AND archived = 0`,
    );
  const read = (id: string) =>
    find.get(projectId, id) as
      { id: string; title: string; updatedAt: string; parentId: string | null } | undefined;
  const writable = (id: string) => {
    const session = read(id);
    return session?.parentId === null ? session : undefined;
  };
  const tabs = [...new Set(opened)]
    .map(writable)
    .filter((session) => session !== undefined)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const manual = selected ? writable(selected) : undefined;
  const editors = tabs.length > 1 ? await projectFileEditors(projectId, path) : [];
  let historical: ReturnType<typeof read>;
  for (const id of editors) {
    historical = read(id);
    while (historical?.parentId) historical = read(historical.parentId);
    if (historical) break;
  }
  const sessions = new Map(
    listSessions(projectId, '', true).map(({ id, title }) => [id, { id, title }]),
  );
  for (const session of [...tabs, historical, manual]) {
    if (session && !sessions.has(session.id)) {
      const { id, title } = session;
      sessions.set(id, { id, title });
    }
  }
  return {
    sessionId: (manual ?? historical ?? tabs[0])?.id ?? null,
    sessions: [...sessions.values()],
  };
}
