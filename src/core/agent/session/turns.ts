import { hostPorts } from '../../ports';

export type TurnState =
  'running' | 'waiting_input' | 'completed' | 'failed' | 'stopped' | 'interrupted';

export type SettledTurnState = Exclude<TurnState, 'running'>;

export interface TurnRecord {
  state: TurnState;
  error?: string;
}

export function beginTurn(sessionId: string, turnId: string): void {
  const now = new Date().toISOString();
  hostPorts()
    .database()
    .prepare(
      `INSERT INTO agent_turns (session_id, turn_id, state, updated_at)
       VALUES (?, ?, 'running', ?)
       ON CONFLICT(session_id, turn_id) DO UPDATE SET
         state = 'running',
         updated_at = excluded.updated_at,
         error = NULL`,
    )
    .run(sessionId, turnId, now);
}

export function settleTurn(
  sessionId: string,
  turnId: string,
  state: SettledTurnState,
  failure?: string,
): void {
  hostPorts()
    .database()
    .prepare(
      `UPDATE agent_turns SET state = ?, updated_at = ?, error = ?
       WHERE session_id = ? AND turn_id = ?`,
    )
    .run(state, new Date().toISOString(), failure ?? null, sessionId, turnId);
}

export function interruptRunningTurns(sessionId: string): void {
  hostPorts()
    .database()
    .prepare(
      `UPDATE agent_turns SET state = 'interrupted', updated_at = ?
       WHERE session_id = ? AND state = 'running'`,
    )
    .run(new Date().toISOString(), sessionId);
}

export function isTurnCompleted(sessionId: string, turnId: string): boolean {
  return Boolean(
    hostPorts()
      .database()
      .prepare("SELECT 1 FROM agent_turns WHERE session_id=? AND turn_id=? AND state='completed'")
      .get(sessionId, turnId),
  );
}

export function sessionTurnRecords(sessionId: string): Map<string, TurnRecord> {
  const rows = hostPorts()
    .database()
    .prepare('SELECT turn_id, state, error FROM agent_turns WHERE session_id = ?')
    .all(sessionId) as { turn_id: string; state: TurnState; error: string | null }[];
  return new Map(
    rows.map(({ turn_id, state, error }) => [
      turn_id,
      { state, ...(error === null ? {} : { error }) },
    ]),
  );
}

export function forgetSessionTurns(sessionId: string): void {
  hostPorts().database().prepare('DELETE FROM agent_turns WHERE session_id = ?').run(sessionId);
}
