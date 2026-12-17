import { create } from 'zustand';
import { chatClient, onAgentEvent } from '../client';
import type { RunEvent, RunStatus } from '../../../../core/protocol/agent';

export interface RunMirror {
  runId: string;
  status: RunStatus;
}

function applyRunEvent(
  bySession: Record<string, RunMirror>,
  event: RunEvent,
): Record<string, RunMirror> {
  return {
    ...bySession,
    [event.sessionId]: {
      runId: event.runId,
      status: event.status,
    },
  };
}

export function runBadge(status: RunStatus): 'running' | 'failed' | 'completed' | null {
  if (status === 'running') return 'running';
  if (status === 'completed' || status === 'failed') return status;
  return null;
}

interface RunsState {
  bySession: Record<string, RunMirror>;
  viewing: Record<string, number>;
  apply: (event: RunEvent) => void;
  startViewing: (sessionId: string) => void;
  stopViewing: (sessionId: string) => void;
  markSeen: (sessionId: string) => void;
}

function isSettled(status: RunStatus): boolean {
  const badge = runBadge(status);
  return badge !== null && badge !== 'running';
}

export const useRuns = create<RunsState>((set, get) => ({
  bySession: {},
  viewing: {},
  apply: (event) => {
    set((state) => ({ bySession: applyRunEvent(state.bySession, event) }));
    if (!isSessionViewed(event.sessionId)) return;
    if (isSettled(event.status)) get().markSeen(event.sessionId);
  },
  startViewing: (sessionId) => {
    set((state) => ({
      viewing: { ...state.viewing, [sessionId]: (state.viewing[sessionId] ?? 0) + 1 },
    }));
    const run = get().bySession[sessionId];
    if (run && isSettled(run.status)) get().markSeen(sessionId);
  },
  stopViewing: (sessionId) =>
    set((state) => {
      const viewing = { ...state.viewing };
      const count = viewing[sessionId] ?? 0;
      if (count > 1) viewing[sessionId] = count - 1;
      else delete viewing[sessionId];
      return { viewing };
    }),
  markSeen: (sessionId) =>
    set((state) => {
      const run = state.bySession[sessionId];
      if (!run || runBadge(run.status) === 'running') return state;
      const bySession = { ...state.bySession };
      delete bySession[sessionId];
      return { bySession };
    }),
}));

export function isSessionViewed(sessionId: string): boolean {
  return (useRuns.getState().viewing[sessionId] ?? 0) > 0;
}

export function useSessionRunStatus(sessionId: string): RunStatus | null {
  return useRuns((state) => state.bySession[sessionId]?.status ?? null);
}

useRuns.subscribe(({ viewing }, previous) => {
  if (viewing !== previous.viewing && typeof window !== 'undefined' && window.delionBot)
    void chatClient.setViewedSessions(Object.keys(viewing)).catch(console.error);
});

onAgentEvent('run-event', useRuns.getState().apply);
