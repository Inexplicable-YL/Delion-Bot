export const schema = `
  PRAGMA journal_mode=WAL;
  PRAGMA busy_timeout=2000;
  PRAGMA journal_size_limit=4194304;
  PRAGMA temp_store=MEMORY;
  PRAGMA secure_delete=ON;
  PRAGMA synchronous=NORMAL;
  CREATE TABLE IF NOT EXISTS telemetry (
    id INTEGER PRIMARY KEY CHECK(id=1),
    state TEXT NOT NULL
  );
`;
