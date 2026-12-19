import { randomUUID } from 'node:crypto';
import { createAssistantMessageEventStream, type Context } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { loadPi, openPiSession } from '../../../../src/core/agent/pi';
import { provideTestHostPorts } from '../../host-mock';

it('retains the model-visible prefix through live project edits and avoids repeating instructions', async () => {
  provideTestHostPorts({});
  const pi = await loadPi();
  let instructions = 'policy-version-a';
  const paths = ['project/saved-a.js'];
  const requests: Context['messages'][] = [];
  const session = await openPiSession({
    cwd: process.cwd(),
    inMemory: pi.SessionManager.inMemory(process.cwd()),
    selection: {
      provider: {
        id: 'request-context',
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
    customTools: [],
    ptc: { enabled: true, refresh: () => true, scriptCatalog: async () => paths.slice() },
    permissions: {
      owner: randomUUID(),
      projectId: null,
      mode: 'full',
      getMode: () => 'full',
      stableTools: [],
      loadTools: async () => [],
      prompt: () => instructions,
    },
    shellPath: '',
    skillPaths: [],
    globalSkillDirs: [],
    disabledSkills: new Set(),
    disabledTools: [],
  });
  session.agent.streamFunction = (model, context) => {
    requests.push(structuredClone(context.messages));
    const stream = createAssistantMessageEventStream();
    stream.end({
      role: 'assistant',
      api: model.api,
      provider: model.provider,
      model: model.id,
      timestamp: Date.now(),
      stopReason: 'stop',
      content: [{ type: 'text', text: 'done' }],
      usage: {
        input: 10,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 20,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    return stream;
  };
  try {
    await session.prompt('first');
    instructions = 'policy-version-b';
    paths.push('project/saved-b.js');
    await session.prompt('second');
    await session.prompt('third');
    expect(requests).toHaveLength(3);
    const [first, second, third] = requests;
    expect(second!.slice(0, first!.length)).toEqual(first);
    expect(third!.slice(0, second!.length)).toEqual(second);
    expect(JSON.stringify(first)).toContain(paths[0]);
    expect(JSON.stringify(second!.slice(first!.length))).toContain(paths[1]);
    expect(JSON.stringify(third!.slice(second!.length))).not.toContain(paths[1]);
    expect(JSON.stringify(second!.slice(first!.length))).toContain(instructions);
    expect(JSON.stringify(third!).split(instructions)).toHaveLength(2);
  } finally {
    session.dispose();
  }
}, 15_000);
