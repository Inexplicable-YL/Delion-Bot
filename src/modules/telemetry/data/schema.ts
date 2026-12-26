export const schema = `
  PRAGMA secure_delete=ON;
  PRAGMA synchronous=FULL;
  CREATE TABLE IF NOT EXISTS telemetry (
    id INTEGER PRIMARY KEY CHECK(id=1),
    state TEXT NOT NULL
  );
`;
