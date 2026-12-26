import { hostPorts } from '../../ports';
import { countDiagnostic, logEvent } from '../../data/diagnostics/health';
import { chatAskInputSchema, type ChatAskInput } from '../../protocol/agent';

export interface PendingInput {
  id: string;
  input: ChatAskInput;
}

export function addPendingInput(sessionId: string, pending: PendingInput): void {
  hostPorts()
    .database()
    .prepare(
      'INSERT OR REPLACE INTO agent_inputs (session_id, input_id, payload, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(sessionId, pending.id, JSON.stringify(pending.input), new Date().toISOString());
}

export function pendingInputIds(sessionId: string): Set<string> {
  const rows = hostPorts()
    .database()
    .prepare('SELECT input_id FROM agent_inputs WHERE session_id = ?')
    .all(sessionId) as { input_id: string }[];
  return new Set(rows.map(({ input_id }) => input_id));
}

export function removePendingInput(sessionId: string, inputId: string): void {
  hostPorts()
    .database()
    .prepare('DELETE FROM agent_inputs WHERE session_id = ? AND input_id = ?')
    .run(sessionId, inputId);
}

export function takePendingInputs(sessionId: string): PendingInput[] {
  const db = hostPorts().database();
  return db.transaction(() => {
    const rows = db
      .prepare(
        'SELECT input_id, payload FROM agent_inputs WHERE session_id = ? ORDER BY created_at, rowid',
      )
      .all(sessionId) as { input_id: string; payload: string }[];
    db.prepare('DELETE FROM agent_inputs WHERE session_id = ?').run(sessionId);
    return rows.flatMap(({ input_id, payload }) => {
      try {
        return [{ id: input_id, input: chatAskInputSchema.parse(JSON.parse(payload)) }];
      } catch {
        countDiagnostic('corrupt', 'agent_inputs');
        logEvent('error', 'storage', 'corrupt-records', {
          sessionId,
          data: { area: 'agent_inputs', bytes: payload.length },
        });
        return [];
      }
    });
  })();
}

export function forgetSessionInputs(sessionId: string): void {
  hostPorts().database().prepare('DELETE FROM agent_inputs WHERE session_id = ?').run(sessionId);
}
