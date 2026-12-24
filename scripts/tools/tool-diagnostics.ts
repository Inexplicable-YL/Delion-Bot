import { DatabaseSync } from 'node:sqlite';
import { toolDiagnostics } from '../../src/core/data/tool-diagnostics.ts';

const [, , path, session] = process.argv;
if (!path || !session)
  throw new Error('Usage: node scripts/tool-diagnostics.ts <nisyro.db> <session-id>');
const db = new DatabaseSync(path, { readOnly: true });
try {
  console.log(JSON.stringify(toolDiagnostics(db, session), null, 2));
} finally {
  db.close();
}
