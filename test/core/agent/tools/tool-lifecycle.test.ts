import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { openPiSession } from '../../../../src/core/agent/pi';
import {
  beginChatTool,
  endChatTool,
  endChatTools,
} from '../../../../src/core/agent/files/chat-files';
import { provideTestHostPorts } from '../../host-mock';

it.each([
  { permissions: false, fail: false },
  { permissions: true, fail: false },
  { permissions: true, fail: true },
])(
  '同批工具在执行时获取历史记录锁，permissions=$permissions，fail=$fail',
  async ({ permissions, fail }) => {
    provideTestHostPorts({});
    const owner = randomUUID();
    const actor = { kind: 'agent' as const, sessionId: owner, turnId: randomUUID() };
    const executed: string[] = [];
    const inputs: unknown[] = [];
    const tools: ToolDefinition[] = ['ls', 'nisyro', 'command'].map((name) => ({
      name,
      label: name,
      description: name,
      timeoutMs: 120_000,
      exposeTimeoutArgument: true,
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      } as ToolDefinition['parameters'],
      async execute(id, args) {
        executed.push(id);
        inputs.push(args);
        if (fail && name === 'nisyro') throw new Error('command failed');
        return { content: [{ type: 'text', text: id }], details: undefined };
      },
    }));
    const session = await openPiSession({
      cwd: '/privacy',
      selection: {
        provider: {
          id: 'tool-lifecycle',
          name: 'test',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'test',
          models: ['test'],
          piProvider: null,
          enabled: true,
        },
        model: 'test',
        effort: null,
      },
      appendSystemPrompt: [],
      restricted: true,
      customTools: tools,
      ...(permissions && {
        permissions: {
          owner,
          projectId: null,
          mode: 'plan' as const,
          getMode: () => 'plan' as const,
          stableTools: tools,
          loadTools: async () => tools,
          prompt: () => '',
        },
      }),
      shellPath: '',
      skillPaths: [],
      globalSkillDirs: [],
      disabledSkills: new Set(),
      disabledTools: [],
      beforeTool: async (call) => {
        await beginChatTool(owner, actor, call);
        return undefined;
      },
      afterTool: (id) => endChatTool(owner, id),
    });
    let requests = 0;
    session.agent.streamFunction = (model) => {
      const stream = createAssistantMessageEventStream();
      const first = requests++ === 0;
      const response: AssistantMessage = {
        role: 'assistant',
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
        stopReason: first ? 'toolUse' : 'stop',
        content: first
          ? ['ls', 'ls', 'nisyro', 'command'].map((name, index) => ({
              type: 'toolCall' as const,
              id: `call-${index}`,
              name,
              arguments: { toolTimeout: 1 },
            }))
          : [{ type: 'text', text: 'done' }],
        usage: {
          input: 10,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 20,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      stream.end(response);
      return stream;
    };
    const prompt = session.prompt('Inspect the workspace.');
    try {
      await vi.waitFor(() => expect(executed).toHaveLength(4), { timeout: 1500 });
      await prompt;
      const results = session.messages.filter((message) => message.role === 'toolResult');
      expect(results).toHaveLength(4);
      expect(inputs).toEqual([{}, {}, {}, {}]);
      expect(results.map((result) => result.isError)).toEqual([false, false, fail, false]);
    } finally {
      await endChatTools(owner);
      await session.abort();
      await prompt;
      session.dispose();
    }
  },
  15_000,
);
