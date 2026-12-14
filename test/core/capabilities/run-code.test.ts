import type { ExtensionToolContext } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import { runCodeTool } from '../../../src/core/capabilities/run-code';
import { provideTestHostPorts } from '../host-mock';

provideTestHostPorts({});

const executeTool = vi.fn();
const context: Pick<ExtensionToolContext, 'tools' | 'executeTool'> = {
  tools: ['read', 'write', 'sandbox_command'].map((name) => ({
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
    { type: 'text', text: '[["read","sandbox_command"],"undefined","undefined","undefined"]' },
  ]);
  expect(
    (await run("return tools.sandbox_command({command:'echo test',background:true})")).isError,
  ).toBe(true);
  expect(executeTool).not.toHaveBeenCalled();
});

it('bounds output and stops a busy VM without blocking the host', async () => {
  const large = await run('return "a".repeat(20000)');
  expect(large.isError).toBe(true);
  expect(JSON.stringify(large).length).toBeLessThan(16384);
  const loop = await run('while(true) {}', undefined, 0.4);
  expect(loop.isError).toBe(true);
});

it('passes cancellation to all running reads and stops queued commands', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  executeTool.mockImplementation((_name, _args, { signal }: { signal: AbortSignal }) => {
    signals.push(signal);
    if (signals.length === 2) started.resolve();
    return new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason)),
    );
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
