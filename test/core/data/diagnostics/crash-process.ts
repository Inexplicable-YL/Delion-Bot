import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  checkpointSession,
  verifySessionFile,
} from '../../../../src/core/agent/session/integrity/check';
import { counters } from '../../../../src/core/data/diagnostics/health';
import { startDiagnostics } from '../../../../src/core/data/diagnostics/runtime';
import { queryTrace } from '../../../../src/core/data/diagnostics/trace';
import { coreSchema } from '../../../../src/core/data/schema';
import { provideHostPorts, type HostPorts } from '../../../../src/core/ports';

const [root = '', mode = ''] = process.argv.slice(2);
const file = join(root, 'session.jsonl');
const line = (value: object) => JSON.stringify(value) + '\n';
const message = (id: string, parentId: string | null, content: string) =>
  line({ type: 'message', id, parentId, timestamp: '', message: { role: 'user', content } });

const db = new Database(join(root, 'nisyro.db'));
db.pragma('journal_mode = WAL');
if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sessions'").get()) {
  db.exec('CREATE TABLE workspace_entries (id TEXT PRIMARY KEY)');
  for (const statement of coreSchema.tables) db.exec(statement);
  db.prepare(
    "INSERT INTO sessions (id, file, created_at, updated_at) VALUES ('s1', ?, '', '')",
  ).run(file);
}
const ports: Partial<HostPorts> = { database: () => db };
Object.assign(ports, { paths: { userData: () => root }, desktop: {} });
provideHostPorts(ports as HostPorts);

const runtime = mode.startsWith('plain-')
  ? undefined
  : startDiagnostics({
      userData: root,
      host: {
        version: '1.0.0',
        versions: {},
        migrations: () => ({
          applied: 0,
          expected: 0,
          missing: [],
          unknown: [],
          lastAppliedAt: null,
        }),
      },
    });

function writeSession() {
  mkdirSync(root, { recursive: true });
  writeFileSync(
    file,
    line({ type: 'session', version: 3, id: 'x', timestamp: '', cwd: root }) +
      message('a', null, 'first'),
  );
  checkpointSession('s1', file);
  appendFileSync(file, message('b', 'a', 'second') + message('c', 'b', 'torn').slice(0, 25));
}

switch (mode) {
  case 'plain-exception':
  case 'exception':
    writeSession();
    setImmediate(() => {
      throw new TypeError('worker state is invalid');
    });
    break;
  case 'plain-malformed':
  case 'malformed':
    setImmediate(() => {
      const error = new Error('replaced');
      Object.defineProperty(error, 'message', { value: { status: 500 } });
      Object.defineProperty(error, 'stack', { value: 42 });
      throw error;
    });
    break;
  case 'rejection':
    void Promise.reject(new RangeError('no handler'));
    break;
  case 'hang':
    writeSession();
    runtime?.log.write('error', 'app', 'before-kill', { sessionId: 's1' });
    process.stdout.write('ready\n');
    setInterval(() => {}, 1000);
    break;
  case 'restart': {
    const integrity = verifySessionFile({ sessionId: 's1', file, source: 'open' });
    process.stdout.write(
      JSON.stringify({
        previous: runtime?.previous?.run,
        integrity,
        trace: queryTrace(db, { sessionId: 's1' }).entries,
        counters: counters(db).total,
      }),
    );
    runtime?.stop();
    db.close();
    break;
  }
}
