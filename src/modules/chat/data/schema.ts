export const feedbackSchema = `
  PRAGMA journal_mode=WAL;
  PRAGMA busy_timeout=2000;
  PRAGMA journal_size_limit=4194304;
  PRAGMA temp_store=MEMORY;
  PRAGMA secure_delete=ON;
  PRAGMA synchronous=FULL;
  PRAGMA foreign_keys=ON;

  CREATE TABLE IF NOT EXISTS feedback_items (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    session_id TEXT NOT NULL,
    session_title TEXT NOT NULL,
    description TEXT NOT NULL,
    contact TEXT NOT NULL,
    turn_count INTEGER NOT NULL,
    image_count INTEGER NOT NULL,
    raw_size INTEGER NOT NULL,
    total_size INTEGER NOT NULL,
    chunk_size INTEGER NOT NULL,
    total_chunks INTEGER NOT NULL,
    payload_sha256 TEXT NOT NULL,
    raw_sha256 TEXT NOT NULL,
    status TEXT NOT NULL,
    acked_chunks INTEGER NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    receipt_id TEXT NOT NULL DEFAULT '',
    receipt_mac TEXT NOT NULL DEFAULT '',
    accepted_at TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS feedback_items_status_due ON feedback_items(status, next_attempt_at);
  CREATE INDEX IF NOT EXISTS feedback_items_created ON feedback_items(created_at DESC);

  CREATE TABLE IF NOT EXISTS feedback_chunks (
    feedback_id TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    chunk_sha256 TEXT NOT NULL,
    byte_len INTEGER NOT NULL,
    data BLOB NOT NULL,
    acked INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(feedback_id, chunk_index),
    FOREIGN KEY(feedback_id) REFERENCES feedback_items(id) ON DELETE CASCADE
  );
`;
