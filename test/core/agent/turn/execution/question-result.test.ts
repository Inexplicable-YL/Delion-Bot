import { it, expect } from 'vitest';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { waitingQuestion } from '../../../../../src/core/agent/turn/execution/question-result';
import { failedReply } from '../../../../../src/core/agent/turn/provider/llm-stream-timeout';
import type { Model, Api } from '@earendil-works/pi-ai';
const call = { type: 'toolCall' as const, id: 'q', name: 'ask_user', arguments: {} };
const assistant = {
  ...failedReply(
    { id: 'm', api: 'openai-completions', provider: 'local' } as Model<Api>,
    '',
    false,
  ),
  stopReason: 'toolUse' as const,
  content: [call, { type: 'text' as const, text: 'please choose' }],
};
const answer = {
  role: 'toolResult' as const,
  content: [],
  timestamp: 1,
  toolCallId: 'q',
  toolName: 'ask_user',
  isError: false,
  details: { autoAnswer: 'automatic' },
};
const user: AgentMessage = { role: 'user', content: 'answer', timestamp: 2 };
it('uses the call and matching result even when another block followed the question', () => {
  expect(waitingQuestion(assistant, [assistant, answer])).toEqual({
    id: 'q',
    autoAnswer: 'automatic',
  });
  expect(waitingQuestion(assistant, [assistant, answer, user])).toBeUndefined();
  expect(
    waitingQuestion(assistant, [assistant, { ...answer, details: { async: true } }]),
  ).toBeUndefined();
});
it('ignores old results, errors, collisions and results from a different tool', () => {
  for (const messages of [
    [answer, assistant],
    [assistant, answer, answer],
    [assistant, { ...answer, isError: true }],
    [assistant, { ...answer, toolName: 'read' }],
  ])
    expect(waitingQuestion(assistant, messages)).toBeUndefined();
});
it('never automatically answers multiple pending questionnaires with one default', () => {
  const batch = { ...assistant, content: [call, { ...call, id: 'second' }] };
  expect(waitingQuestion(batch, [batch, { ...answer, toolCallId: 'second' }, answer])).toEqual({
    id: 'second',
  });
});
