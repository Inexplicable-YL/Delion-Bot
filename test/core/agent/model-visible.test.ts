import { createAssistantMessageEventStream, type ToolCall } from '@earendil-works/pi-ai';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { format, resolveConfig } from 'prettier';
import { expect, it } from 'vitest';
import { closeDatabase, getDatabase, openDatabase } from '../../../src/app/main/database';
import { agentEnvironment } from '../../../src/core/agent/environment';
import { loadPi, openPiSession } from '../../../src/core/agent/pi';
import { chatSessionDirectory, writePermissionMode } from '../../../src/core/agent/session/store';
import { remotesModule } from '../../../src/modules/remotes';
import { workspaceModule } from '../../../src/modules/workspace';
import { provideTestHostPorts } from '../host-mock';

it('记录计划模式发给模型的提示词、工具定义和命令帮助', async () => {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'delion-model-visible-')));
  const id = '10000000-0000-4000-8000-000000000001';
  try {
    provideTestHostPorts({
      database: getDatabase,
      paths: {
        home: () => profile,
        userData: () => profile,
        storage: () => profile,
      },
    });
    const database = openDatabase([remotesModule, workspaceModule]);
    const cwd = chatSessionDirectory(id);
    database
      .prepare(
        'INSERT INTO sessions (id, cwd, file, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, cwd, 'fixture.jsonl', '2026-01-01', '2026-01-01');
    writePermissionMode(id, 'plan');
    workspaceModule.register?.();
    const options = await agentEnvironment().sessionOptions(null, cwd, { sessionId: id });
    const pi = await loadPi();
    const session = await openPiSession({
      ...options,
      cwd,
      inMemory: pi.SessionManager.inMemory(cwd),
      selection: {
        provider: {
          id: 'model-visible',
          name: 'test',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'fixture',
          models: ['test'],
          piProvider: null,
          enabled: true,
        },
        model: 'test',
        effort: null,
      },
    });
    let requests = 0;
    let prompt = '';
    let tools: unknown;
    session.agent.streamFunction = (model, context) => {
      const first = requests++ === 0;
      if (first) {
        const instructions = context.messages.filter((message) => message.role === 'system');
        prompt = instructions
          .flatMap(({ content, sections }) => [
            typeof content === 'string' ? content : content.map(({ text }) => text).join(''),
            ...Object.values(sections ?? {}),
          ])
          .filter(Boolean)
          .join('\n\n');
        tools = instructions.flatMap(({ toolsAdded }) => toolsAdded ?? []);
      }
      const last = context.messages.at(-1);
      const listing =
        last?.role === 'toolResult' && last.toolCallId === 'list' ? last.content[0] : undefined;
      const call: Pick<ToolCall, 'name' | 'id' | 'arguments'> | undefined = first
        ? { id: 'help', name: 'delion', arguments: { command: 'help' } }
        : requests === 2
          ? { id: 'list', name: 'recall_output', arguments: { tool: 'delion' } }
          : requests === 3 && listing?.type === 'text'
            ? {
                id: 'recall',
                name: 'recall_output',
                arguments: { ref: JSON.parse(listing.text).items[0].ref },
              }
            : undefined;
      const stream = createAssistantMessageEventStream();
      stream.end({
        role: 'assistant',
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: 1,
        stopReason: call ? 'toolUse' : 'stop',
        content: call ? [{ type: 'toolCall', ...call }] : [{ type: 'text', text: 'Ready.' }],
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      });
      return stream;
    };
    try {
      await session.prompt('Show the available commands.');
      const help = session.messages.find((message) => message.role === 'toolResult');
      expect(help).toMatchObject({ toolName: 'delion', isError: false });
      expect(tools).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'delion' })]));
      const content = help?.content[0];
      expect(help?.content).toHaveLength(1);
      if (content?.type !== 'text') throw new Error('Expected delion help as text.');
      const recalled = session.messages.find(
        (message) => message.role === 'toolResult' && message.toolCallId === 'recall',
      );
      if (recalled?.role !== 'toolResult' || recalled.content[0]?.type !== 'text')
        throw Error('Missing recalled text');
      expect(JSON.parse(recalled.content[0].text)).toMatchObject({
        tool: 'delion',
        text: content.text.slice(0, 16_384),
      });
      const normalizePath = (text: string) =>
        text
          .replaceAll(profile, '<profile>')
          .replaceAll(profile.replaceAll('\\', '/'), '<profile>')
          .replace(/<profile>(?:[\\/][\w.-]+)+/g, (path) => path.replaceAll('\\', '/'));
      const formatting = await resolveConfig(import.meta.filename);
      const json = (value: unknown) =>
        format(
          JSON.stringify(value, (_key, part: unknown) =>
            typeof part === 'string' ? normalizePath(part) : part,
          ),
          { ...formatting, parser: 'json' },
        );
      expect(prompt).toContain('## Role');
      await expect(normalizePath(prompt) + '\n').toMatchFileSnapshot(
        './fixtures/system-prompt.expected.txt',
      );
      await expect(await json(tools)).toMatchFileSnapshot('./fixtures/tool-schemas.expected.json');
      await expect(await json(JSON.parse(content.text))).toMatchFileSnapshot(
        './fixtures/delion-help.expected.json',
      );
    } finally {
      session.dispose();
    }
  } finally {
    closeDatabase();
    rmSync(profile, { recursive: true, force: true });
  }
});
