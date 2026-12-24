import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { channel } from 'node:diagnostics_channel';
import { describe, expect, it } from 'vitest';
import {
  admitSystemReminder,
  candidateFromMessage,
  reminderCadence,
  reminderFingerprint,
  reminderLedger,
  reminderLedgerSummary,
  reminderSegmentStart,
  reminderWindowState,
} from '../../../../src/core/agent/context/system-reminder';

function reminder(customType: string, content: string, timestamp = 1): AgentMessage {
  return {
    role: 'custom',
    customType,
    content,
    display: false,
    details: {},
    timestamp,
  } as AgentMessage;
}

function summary(timestamp = 10): AgentMessage {
  return {
    role: 'compactionSummary',
    summary: 'compacted',
    tokensBefore: 100,
    timestamp,
  } as AgentMessage;
}

function assistantRound(id: string, tool = 'read'): AgentMessage {
  return {
    role: 'assistant',
    api: 'openai-completions',
    provider: 'local',
    model: 'one',
    timestamp: 1,
    stopReason: 'toolUse',
    content: [{ type: 'toolCall', id, name: tool, arguments: {} }],
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  } as AgentMessage;
}

describe('system reminder state', () => {
  it('tracks active reminders per window and counts duplicates', () => {
    const history = [
      reminder('runtime', 'first'),
      reminder('tasks', 'active'),
      summary(),
      reminder('runtime', 'after compact'),
      reminder('runtime', 'after compact'),
    ];
    expect(reminderSegmentStart(history)).toBe(3);
    expect(reminderWindowState(history, 'runtime')).toMatchObject({
      present: true,
      count: 2,
      duplicates: 1,
      bytes: 'after compact'.length * 2,
    });
    expect(reminderWindowState(history, 'tasks').present).toBe(false);
    expect(Object.keys(reminderLedger(history))).toEqual(['runtime']);
    expect(reminderLedgerSummary(history)).toEqual({
      activeTypes: 1,
      activeReminders: 2,
      duplicates: 1,
      bytes: 'after compact'.length * 2,
      types: ['runtime'],
    });
  });

  it('admits, updates, deduplicates, and budgets reminders', () => {
    const base = [reminder('tasks', 'old')];
    expect(
      admitSystemReminder({ messages: base, candidate: { customType: 'tasks', content: 'new' } }),
    ).toMatchObject({ admit: true, reason: 'updated', existing: { customType: 'tasks' } });
    expect(
      admitSystemReminder({ messages: base, candidate: { customType: 'tasks', content: 'old' } }),
    ).toMatchObject({ admit: false, reason: 'unchanged' });
    expect(
      admitSystemReminder({
        messages: [...base, reminder('tasks', 'new')],
        candidate: { customType: 'tasks', content: 'old' },
      }),
    ).toMatchObject({ admit: false, reason: 'duplicate' });
    expect(
      admitSystemReminder({ messages: base, candidate: { customType: 'tasks', content: '  ' } }),
    ).toMatchObject({ admit: false, reason: 'empty' });
    expect(
      admitSystemReminder({
        messages: [],
        candidate: { customType: 'tasks', content: 'large reminder' },
        budget: { currentTokens: 100, limitTokens: 101 },
      }),
    ).toMatchObject({ admit: false, reason: 'over-budget', overBudget: true });
    expect(
      admitSystemReminder({
        messages: [],
        candidate: { customType: 'tasks', content: 'large reminder', priority: 'critical' },
        budget: { currentTokens: 100, limitTokens: 101 },
      }),
    ).toMatchObject({ admit: true, overBudget: true });
    expect(
      admitSystemReminder({
        messages: base,
        candidate: { customType: 'tasks', content: 'old' },
        force: true,
      }),
    ).toMatchObject({ admit: true, reason: 'forced' });
    const candidate = candidateFromMessage(
      reminder('tasks', 'from message') as Extract<AgentMessage, { role: 'custom' }>,
    );
    expect(candidate).toEqual({ customType: 'tasks', content: 'from message' });
    expect(reminderFingerprint('tasks', 'old')).toBe(reminderFingerprint('tasks', 'old'));
  });

  it('publishes admission diagnostics only when observed', () => {
    const seen: unknown[] = [];
    const listener = (event: unknown) => seen.push(event);
    const diagnostics = channel('nisyro.agent.system-reminder.admission');
    diagnostics.subscribe(listener);
    try {
      admitSystemReminder({
        messages: [],
        candidate: { customType: 'tasks', content: 'hello' },
        modelId: 'one',
      });
      expect(seen).toEqual([
        expect.objectContaining({ customType: 'tasks', admit: true, reason: 'admitted' }),
      ]);
    } finally {
      diagnostics.unsubscribe(listener);
    }
  });
});

describe('reminder cadence', () => {
  it('counts iterations or turns and resets on reminders and inspections', () => {
    const messages = [
      reminder('custom-type', 'previous', 0),
      assistantRound('1'),
      assistantRound('2'),
      assistantRound('3', 'inspect'),
      assistantRound('4'),
      { role: 'user', content: 'next', timestamp: 5 } as AgentMessage,
      assistantRound('5'),
    ];
    expect(
      reminderCadence(messages, {
        customType: 'custom-type',
        interval: 3,
        inspectionTools: ['inspect'],
      }),
    ).toMatchObject({
      iterations: 2,
      turns: 1,
      due: false,
      lastReminderIndex: 0,
      lastInspectionIndex: 3,
    });
    expect(
      reminderCadence(messages, {
        customType: 'custom-type',
        interval: 2,
        inspectionTools: ['inspect'],
      }),
    ).toMatchObject({ due: true, iterations: 2 });
    expect(
      reminderCadence(messages, {
        customType: 'custom-type',
        interval: 1,
        countTurns: true,
      }),
    ).toMatchObject({ due: true, turns: 1 });
  });
});
