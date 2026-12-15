import type { ExtensionToolContext } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import { createRunCodeTool } from '../../../src/core/capabilities/run-code';
import { provideTestHostPorts } from '../host-mock';

provideTestHostPorts({});

const runCodeTool = createRunCodeTool();
const executeTool = vi.fn();
const context: Pick<ExtensionToolContext, 'tools' | 'executeTool'> = {
  tools: [
    'read',
    'write',
    'sandbox_command',
    'task_list',
    'mcp_demo',
    'ask_user',
    'task',
    'exit_plan_mode',
    'run_code',
    'read_skill',
    'get_goal',
    'update_goal',
  ].map((name) => ({
    name,
    label: name,
    description: name,
    parameters: { type: 'object' },
    execute: vi.fn(),
  })),
  executeTool,
};
function run(code: string, signal?: AbortSignal, timeout?: number) {
  return runCodeTool.execute(
    'program',
    { code, timeout },
    signal,
    undefined,
    context as ExtensionToolContext,
  );
}

it('only exposes available program tools without Node access or detached commands', async () => {
  const result = await run(
    'return [Object.keys(tools), typeof process, typeof require, typeof fetch]',
  );
  expect(result.content).toEqual([
    {
      type: 'text',
      text: '[["read","write","sandbox_command","task_list","mcp_demo"],"undefined","undefined","undefined"]',
    },
  ]);
  expect(
    (await run("return tools.sandbox_command({command:'echo test',background:true})")).isError,
  ).toBe(true);
  expect(executeTool).not.toHaveBeenCalled();
});

it('serializes mutations and exposes structured, JSON and text results', async () => {
  const events: string[] = [];
  executeTool.mockImplementation(async (name: string) => {
    events.push(name);
    await Promise.resolve();
    events.push('done');
    return {
      toolCall: { id: name },
      isError: false,
      result: {
        content: [{ type: 'text', text: name === 'task_list' ? '[]' : '/workspace/file' }],
        ...(name === 'mcp_demo' && { structuredContent: { count: 3 } }),
      },
    };
  });
  const result = await run(`
    const [path, info, tasks] = await Promise.all([
      tools.write({path:'file',content:'a'.repeat(10000)}), tools.mcp_demo({}), tools.task_list()
    ]);
    return [path, info.count, tasks.length];`);
  expect(result.content).toEqual([{ type: 'text', text: '["/workspace/file",3,0]' }]);
  expect(events).toEqual(['write', 'done', 'mcp_demo', 'done', 'task_list', 'done']);
});

it('commits bounded JSON copies only on successful completion in the same session', async () => {
  expect((await run(`store("items", [1], "results"); load("items").push(2)`)).isError).toBe(false);
  expect((await run(`store("items", [2]); throw Error("stop")`)).isError).toBe(true);
  expect((await run(`store("items", "a".repeat(2097152))`)).isError).toBe(true);
  expect((await run(`return [load(), load("items"), typeof load("missing")]`)).content).toEqual([
    { type: 'text', text: '[{"items":"results"},[1],"undefined"]' },
  ]);
  const other = await createRunCodeTool().execute(
    'other',
    { code: 'return load()' },
    undefined,
    undefined,
    context as ExtensionToolContext,
  );
  expect(other.content).toEqual([{ type: 'text', text: '{}' }]);
});

it('bounds output and stops a busy VM without blocking the host', async () => {
  const large = await run('return "a".repeat(20000)');
  expect(large.isError).toBe(true);
  expect(JSON.stringify(large).length).toBeLessThan(16384);
  const loop = await run('while(true) {}', undefined, 0.4);
  expect(loop.isError).toBe(true);
});

it('stops without waiting for unresponsive reads and cancels queued commands', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  executeTool.mockImplementation((_name, _args, { signal }: { signal: AbortSignal }) => {
    signals.push(signal);
    if (signals.length === 2) started.resolve();
    return new Promise(() => {});
  });
  const result = run(
    "return Promise.all([tools.read({path:'a'}),tools.read({path:'b'}),tools.sandbox_command({command:'echo queued'})])",
    controller.signal,
  );
  await started.promise;
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
});
