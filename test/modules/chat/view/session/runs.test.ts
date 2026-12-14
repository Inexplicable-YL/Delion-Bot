import { describe, expect, it, vi } from 'vitest';
import type { RunEvent } from '../../../../../src/core/protocol/agent';

const { runEventListeners, invoke } = vi.hoisted(() => {
  const listeners: Array<(event: RunEvent) => void> = [];
  const invoke = vi.fn(async () => undefined);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      delionBot: {
        bridge: {
          invoke,
          subscribe: (channel: string, listener: (event: RunEvent) => void) => {
            if (channel === 'agent:run-event') listeners.push(listener);
            return () => {};
          },
        },
      },
    },
  });
  return { runEventListeners: listeners, invoke };
});
import { runBadge, useRuns } from '../../../../../src/modules/chat/view/session/runs';

function event(sessionId: string, status: RunEvent['status'], activeTool?: string): RunEvent {
  return { sessionId, runId: 'r1', status, activeTool };
}

describe('runs mirror', () => {
  it('run-event 推送按 sessionId 归并为最新状态', () => {
    useRuns.setState({ bySession: {} });
    runEventListeners[0]!(event('s1', 'waiting_input'));
    runEventListeners[0]!(event('s1', 'running'));
    runEventListeners[0]!(event('s2', 'running'));
    expect(useRuns.getState().bySession['s1']).toEqual({
      runId: 'r1',
      status: 'running',
    });
    expect(useRuns.getState().bySession['s2']?.status).toBe('running');
  });

  it('runBadge：running → running，completed/failed 保留，其余不出徽标', () => {
    expect(runBadge('running')).toBe('running');
    expect(runBadge('completed')).toBe('completed');
    expect(runBadge('failed')).toBe('failed');
    expect(runBadge('stopped')).toBeNull();
    expect(runBadge('waiting_input')).toBeNull();
  });

  it('markSeen 清掉终态记录供导航消徽标，运行中状态保留', () => {
    useRuns.setState({
      bySession: {
        done: { runId: 'r1', status: 'completed' },
        live: { runId: 'r2', status: 'running' },
        stopped: { runId: 'r3', status: 'stopped' },
      },
    });
    useRuns.getState().markSeen('done');
    useRuns.getState().markSeen('live');
    useRuns.getState().markSeen('stopped');
    expect(useRuns.getState().bySession['done']).toBeUndefined();
    expect(useRuns.getState().bySession['stopped']).toBeUndefined();
    expect(useRuns.getState().bySession['live']?.status).toBe('running');
  });

  it('正在看的对话打开时和等待回答、结束时把它的通知标为已读', () => {
    invoke.mockClear();
    useRuns.getState().startViewing('watched');
    runEventListeners[0]!(event('watched', 'running'));
    runEventListeners[0]!(event('watched', 'waiting_input'));
    runEventListeners[0]!(event('watched', 'failed'));
    runEventListeners[0]!(event('elsewhere', 'failed'));
    useRuns.getState().stopViewing('watched');
    expect(invoke.mock.calls).toEqual([
      ['chat:readSessionNotices', 'watched'],
      ['chat:readSessionNotices', 'watched'],
      ['chat:readSessionNotices', 'watched'],
    ]);
  });
});
