import { describe, expect, it } from 'vitest';
import { groupBranchTurns } from '../../../../src/core/agent/session/feedback-snapshot';
import type { TurnRecord } from '../../../../src/core/agent/session/turns';

describe('groupBranchTurns', () => {
  it('slices the last 8 turns and keeps all unredacted content intact', () => {
    const branch: unknown[] = [];
    const records = new Map<string, TurnRecord>();
    for (let i = 1; i <= 12; i++) {
      const turnId = `turn-${i}`;
      const rawSecret = ['raw', 'token', String(i)].join('-');
      records.set(turnId, { state: 'completed' });
      branch.push(
        {
          type: 'message',
          id: `u-${i}`,
          message: {
            role: 'user',
            content: `[meta]${JSON.stringify({ turnId })}[/meta]Prompt ${i} ${rawSecret}`,
          },
        },
        {
          type: 'message',
          id: `a-${i}`,
          message: {
            role: 'assistant',
            provider: 'anthropic',
            model: 'claude-sonnet-4',
            stopReason: 'stop',
            usage: { totalTokens: 100 + i },
            content: [
              { type: 'thinking', thinking: `Thought ${i}` },
              {
                type: 'toolCall',
                id: `c-${i}`,
                name: 'run_code',
                arguments: { code: `return ${i};` },
              },
              { type: 'text', text: `Answer ${i}` },
            ],
          },
        },
        {
          type: 'message',
          id: `t-${i}`,
          message: {
            role: 'toolResult',
            toolCallId: `c-${i}`,
            toolName: 'run_code',
            isError: i === 12,
            content: [{ type: 'text', text: `Result ${i} ${rawSecret}` }],
            nestedCalls: { count: 1 },
          },
        },
      );
    }

    const grouped = groupBranchTurns(branch, records, 8);
    expect(grouped.totalTurns).toBe(12);
    expect(grouped.turns).toHaveLength(8);
    const serialized = JSON.stringify(grouped.turns);
    expect(serialized).toContain('raw-token-5');
    expect(serialized).toContain('raw-token-12');
    expect(serialized).not.toContain('raw-token-4');
    expect(serialized).toContain('return 12;');
    expect(serialized).toContain('Thought 12');
    expect(serialized).toContain('nestedCalls');
  });

  it('handles empty branches gracefully', () => {
    const grouped = groupBranchTurns([], new Map(), 8);
    expect(grouped.totalTurns).toBe(0);
    expect(grouped.turns).toEqual([]);
  });
});
