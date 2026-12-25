import type { AgentToolResult, WorkspaceChat } from '../../../../core/protocol/agent';
import {
  nextTodo,
  programChecklist,
  readTodoResult,
  summarizeTodos,
  type TodoResult,
} from '../../../../core/protocol/todo';

type ChatMessage = WorkspaceChat['messages'][number];

function writtenTodos(step: AgentToolResult) {
  if (!step.output || step.output.isError) return;
  if (step.name === 'run_code') return programChecklist(step.output.details);
  if (step.name !== 'todo_write' || step.finishedAt === undefined) return;
  const result = readTodoResult(step.output.details);
  return result?.source === step.id ? result : undefined;
}

function latestWrite(message: ChatMessage) {
  if (message.role !== 'assistant' || !message.toolResults) return;
  for (let index = message.toolResults.length - 1; index >= 0; index--) {
    const result = writtenTodos(message.toolResults[index]!);
    if (result) return result;
  }
}

function todoView(result: TodoResult, userMessages: number) {
  const { todos } = result;
  if (!todos.length) return;
  const summary = summarizeTodos(todos);
  if (!summary.active && userMessages) return;
  const current = nextTodo(todos);
  return {
    todos,
    summary,
    current,
    total: summary.total - summary.cancelled,
  };
}

export type SessionTodos = NonNullable<ReturnType<typeof todoView>>;

export function sessionTodos(messages: readonly ChatMessage[], history?: readonly ChatMessage[]) {
  let userMessages = 0;
  for (const segment of [messages, history]) {
    if (!segment) continue;
    for (let index = segment.length - 1; index >= 0; index--) {
      const message = segment[index]!;
      if (message.role === 'user' && !message.scheduled && !message.task && !message.compacted)
        userMessages++;
      const result = latestWrite(message);
      if (result) return todoView(result, userMessages);
    }
  }
}
