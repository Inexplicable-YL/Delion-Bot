import type { Schema } from '../ports';

export const prunePermissionDecisions = `
  DELETE FROM permission_decisions
  WHERE decided_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-90 days');
  DELETE FROM permission_decisions
  WHERE rowid <= (SELECT MAX(rowid) FROM permission_decisions) - 10000;
`;

const modelAttempts = `
  CREATE TABLE IF NOT EXISTS model_attempts (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    metrics TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS model_attempts_by_session ON model_attempts(session_id, id);
  CREATE TRIGGER IF NOT EXISTS prune_model_attempts AFTER INSERT ON model_attempts
  BEGIN
    DELETE FROM model_attempts WHERE session_id = NEW.session_id AND id <= (
      SELECT id FROM model_attempts WHERE session_id = NEW.session_id ORDER BY id DESC LIMIT 1 OFFSET 256
    );
  END;
`;

const toolAudit = `CREATE TABLE IF NOT EXISTS tool_audit (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  trace_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  parent_tool_call_id TEXT,
  tool_name TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  child_count INTEGER NOT NULL,
  permission TEXT NOT NULL,
  error_code TEXT,
  PRIMARY KEY (session_id, trace_id, tool_call_id)
)`;

const agentTurns = `CREATE TABLE IF NOT EXISTS agent_turns (
  session_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  state TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error TEXT,
  PRIMARY KEY (session_id, turn_id)
)`;

const agentInputs = `CREATE TABLE IF NOT EXISTS agent_inputs (
  session_id TEXT NOT NULL,
  input_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, input_id)
)`;

const agentTaskHistory = `CREATE TABLE IF NOT EXISTS agent_task_history (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  exit_code INTEGER,
  PRIMARY KEY (session_id, task_id)
)`;

const agentTasks = `CREATE TABLE IF NOT EXISTS agent_tasks (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  exit_code INTEGER,
  notified INTEGER NOT NULL DEFAULT 0,
  collected INTEGER NOT NULL DEFAULT 0,
  log_path TEXT,
  error TEXT,
  error_code TEXT,
  timed_out INTEGER NOT NULL DEFAULT 0,
  reply TEXT,
  notice TEXT,
  pid INTEGER,
  process_start TEXT,
  remote_target TEXT,
  cleanup_pending INTEGER NOT NULL DEFAULT 0,
  cursor INTEGER NOT NULL DEFAULT 0,
  output_truncated INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, task_id)
)`;

export const coreSchema: Schema = {
  tables: [
    `CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT REFERENCES workspace_entries(id) ON DELETE SET NULL,
      cwd TEXT,
      file TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '新对话',
      title_temporary INTEGER NOT NULL DEFAULT 0,
      message_count INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      provider_id TEXT,
      model TEXT,
      effort TEXT,
      parent_id TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_sessions_visibility ON sessions(project_id, archived, pinned, updated_at DESC)`,
    `CREATE TABLE IF NOT EXISTS permission_decisions (
      request_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      project_id TEXT,
      capability TEXT NOT NULL,
      title TEXT NOT NULL,
      decision TEXT NOT NULL,
      scope TEXT NOT NULL,
      grant_fingerprints TEXT NOT NULL,
      decided_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS permission_decisions_by_time ON permission_decisions(decided_at)`,
    `CREATE TRIGGER IF NOT EXISTS prune_permission_decisions AFTER INSERT ON permission_decisions
      BEGIN
        ${prunePermissionDecisions}
      END`,
    toolAudit,
    modelAttempts,
    agentTurns,
    agentInputs,
    agentTasks,
  ],
  migrations: {
    '20261220-model-attempts': (db) => {
      db.exec(modelAttempts);
    },
    '20261220-agent-task-outcome': (db) => {
      db.exec('ALTER TABLE agent_tasks ADD COLUMN error_code TEXT');
      db.exec('ALTER TABLE agent_tasks ADD COLUMN timed_out INTEGER NOT NULL DEFAULT 0');
    },
    '20261219-agent-task-cleanup': (db) => {
      db.exec('ALTER TABLE agent_tasks ADD COLUMN remote_target TEXT');
      db.exec('ALTER TABLE agent_tasks ADD COLUMN cleanup_pending INTEGER NOT NULL DEFAULT 0');
    },
    '20261218-agent-task-state': (db) => {
      db.exec('ALTER TABLE agent_tasks ADD COLUMN pid INTEGER');
      db.exec('ALTER TABLE agent_tasks ADD COLUMN process_start TEXT');
      db.exec('ALTER TABLE agent_tasks ADD COLUMN cursor INTEGER NOT NULL DEFAULT 0');
      db.exec('ALTER TABLE agent_tasks ADD COLUMN output_truncated INTEGER NOT NULL DEFAULT 0');
    },
    '20261217-agent-task-reply': (db) => {
      db.exec('ALTER TABLE agent_tasks ADD COLUMN reply TEXT');
    },
    '20261216-agent-task-persistence': (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS agent_tasks (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        exit_code INTEGER,
        notified INTEGER NOT NULL DEFAULT 0,
        collected INTEGER NOT NULL DEFAULT 0,
        log_path TEXT,
        error TEXT,
        notice TEXT,
        PRIMARY KEY (session_id, task_id)
      )`);
      db.exec(`INSERT OR IGNORE INTO agent_tasks
        (session_id, task_id, kind, label, status, started_at, finished_at, exit_code, notified)
        SELECT session_id, task_id, kind, label, status, started_at, finished_at, exit_code, 1
        FROM agent_task_history`);
    },
    '20261215-tool-audit': (db) => {
      db.exec(toolAudit);
    },
    '20261215-ptc-scripts-opt-in': (db) => {
      db.exec(`UPDATE workspace_settings SET value=json_insert(value,'$[#]','save_run_code_script')
        WHERE key='tools-disabled'`);
    },
    '20261208-agent-turns': (db) => {
      db.exec(agentTurns);
    },
    '20261208-agent-inputs': (db) => {
      db.exec(agentInputs);
    },
    '20261210-agent-task-history': (db) => {
      db.exec(agentTaskHistory);
    },
  },
};
