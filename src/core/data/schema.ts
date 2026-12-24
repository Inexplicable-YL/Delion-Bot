import type { Schema } from '../ports';

export const auditLimits = {
  tool_audit: { session: 5000, total: 100_000 },
  model_attempts: { session: 256, total: 50_000 },
  permission_decisions: { total: 10_000, days: 90 },
  trace_events: { session: 4000, total: 100_000 },
  agent_turns: { session: 5000 },
  agent_inputs: { session: 1000 },
} as const;

const countRemoved = (table: string) => `
  INSERT INTO diagnostic_counters (kind, area, count, last_at, last_code)
  SELECT 'truncated', '${table}', changes(), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL
  WHERE changes() > 0
  ON CONFLICT(kind, area) DO UPDATE SET
    count = count + excluded.count, last_at = excluded.last_at;
`;

const keepNewest = (table: string, total: number) => `
  DELETE FROM ${table} WHERE rowid <= (SELECT MAX(rowid) FROM ${table}) - ${total};
  ${countRemoved(table)}
`;

const keepNewestInSession = (table: string, limit: number) => `
  DELETE FROM ${table} WHERE session_id = NEW.session_id AND rowid <= (
    SELECT rowid FROM ${table} WHERE session_id = NEW.session_id
    ORDER BY rowid DESC LIMIT 1 OFFSET ${limit}
  );
  ${countRemoved(table)}
`;

export const prunePermissionDecisions = `
  DELETE FROM permission_decisions
  WHERE decided_at < strftime(
    '%Y-%m-%dT%H:%M:%fZ', 'now', '-${auditLimits.permission_decisions.days} days'
  );
  ${countRemoved('permission_decisions')}
  ${keepNewest('permission_decisions', auditLimits.permission_decisions.total)}
`;

const diagnosticCounters = `CREATE TABLE IF NOT EXISTS diagnostic_counters (
  kind TEXT NOT NULL,
  area TEXT NOT NULL,
  count INTEGER NOT NULL,
  last_at TEXT NOT NULL,
  last_code TEXT,
  PRIMARY KEY (kind, area)
)`;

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

const localDiagnostics = [
  'ALTER TABLE tool_audit ADD COLUMN turn_id TEXT',
  'ALTER TABLE tool_audit ADD COLUMN attempt_id TEXT',
  'CREATE INDEX IF NOT EXISTS tool_audit_by_session ON tool_audit(session_id)',
  'CREATE INDEX IF NOT EXISTS tool_audit_by_time ON tool_audit(started_at)',
  `CREATE TRIGGER IF NOT EXISTS prune_tool_audit AFTER INSERT ON tool_audit
    BEGIN
      ${keepNewestInSession('tool_audit', auditLimits.tool_audit.session)}
      ${keepNewest('tool_audit', auditLimits.tool_audit.total)}
    END`,
  'ALTER TABLE model_attempts ADD COLUMN turn_id TEXT',
  'ALTER TABLE model_attempts ADD COLUMN attempt_id TEXT',
  'ALTER TABLE model_attempts ADD COLUMN parent_id TEXT',
  'ALTER TABLE model_attempts ADD COLUMN created_at INTEGER',
  `UPDATE model_attempts SET created_at = json_extract(metrics, '$.startedAt')
    WHERE json_valid(metrics)`,
  'CREATE INDEX IF NOT EXISTS model_attempts_by_time ON model_attempts(created_at)',
  'DROP TRIGGER IF EXISTS prune_model_attempts',
  `CREATE TRIGGER prune_model_attempts AFTER INSERT ON model_attempts
    BEGIN
      ${keepNewestInSession('model_attempts', auditLimits.model_attempts.session)}
      ${keepNewest('model_attempts', auditLimits.model_attempts.total)}
    END`,
  'ALTER TABLE permission_decisions ADD COLUMN turn_id TEXT',
  'ALTER TABLE permission_decisions ADD COLUMN tool_call_id TEXT',
  `CREATE INDEX IF NOT EXISTS permission_decisions_by_session
    ON permission_decisions(session_id, decided_at)`,
  'DROP TRIGGER IF EXISTS prune_permission_decisions',
  `CREATE TRIGGER prune_permission_decisions AFTER INSERT ON permission_decisions
    BEGIN
      ${prunePermissionDecisions}
    END`,
  'CREATE INDEX IF NOT EXISTS agent_turns_by_session ON agent_turns(session_id)',
  `CREATE TRIGGER IF NOT EXISTS prune_agent_turns AFTER INSERT ON agent_turns
    BEGIN
      ${keepNewestInSession('agent_turns', auditLimits.agent_turns.session)}
    END`,
  `CREATE TRIGGER IF NOT EXISTS limit_agent_inputs BEFORE INSERT ON agent_inputs
    WHEN (SELECT COUNT(*) FROM agent_inputs WHERE session_id = NEW.session_id)
      >= ${auditLimits.agent_inputs.session}
    BEGIN
      SELECT RAISE(ABORT, 'Too many queued inputs in this session.');
    END`,
  `CREATE TABLE IF NOT EXISTS trace_events (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    turn_id TEXT,
    span_id TEXT NOT NULL,
    parent_id TEXT,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    at INTEGER NOT NULL,
    duration_ms INTEGER,
    attributes TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS trace_events_by_session ON trace_events(session_id, id)',
  'CREATE INDEX IF NOT EXISTS trace_events_by_time ON trace_events(at)',
  `CREATE TRIGGER IF NOT EXISTS prune_trace_events AFTER INSERT ON trace_events
    BEGIN
      ${keepNewestInSession('trace_events', auditLimits.trace_events.session)}
      ${keepNewest('trace_events', auditLimits.trace_events.total)}
    END`,
  `CREATE TABLE IF NOT EXISTS session_integrity (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    file TEXT NOT NULL,
    status TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    entries INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    source TEXT NOT NULL,
    issues TEXT NOT NULL,
    checked_at INTEGER NOT NULL,
    repaired_at INTEGER,
    backup TEXT
  )`,
];

export const coreSchema: Schema = {
  tables: [
    diagnosticCounters,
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
    toolAudit,
    modelAttempts,
    agentTurns,
    agentInputs,
    agentTasks,
    ...localDiagnostics,
  ],
  migrations: {
    '20261224-local-diagnostics': (db) => {
      for (const statement of [diagnosticCounters, ...localDiagnostics]) db.exec(statement);
    },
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
