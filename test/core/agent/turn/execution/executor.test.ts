import { expect, it, vi } from 'vitest';
import type { ToolDefinition, ExtensionToolContext } from '@earendil-works/pi-coding-agent';
import { ToolAdmission } from '../../../../../src/core/agent/turn/execution/admission';
import { TurnExecutor } from '../../../../../src/core/agent/turn/execution/executor';
const context = {} as ExtensionToolContext;
const output = { content: [{ type: 'text' as const, text: 'ok' }], details: undefined };
function setup(
  execute: ToolDefinition['execute'],
  before?: ConstructorParameters<typeof TurnExecutor>[0]['before'],
) {
  const catalog = {
    epoch: 1,
    ptc: false,
    signal: new AbortController().signal,
    canDispatch: () => true,
    canBind: () => true,
  };
  const admission = new ToolAdmission(catalog);
  const executor = new TurnExecutor({
    catalog,
    admission,
    checkEdit: () => undefined,
    denied: vi.fn(),
    pendingImages: () => 0,
    before,
  });
  const tool = executor.wrap({
    name: 'write',
    label: 'write',
    description: 'test',
    parameters: { type: 'object' } as ToolDefinition['parameters'],
    execute,
  });
  const update = vi.fn();
  const call = () => {
    const input = { path: 'original' };
    admission.reserve({ toolName: 'write', toolCallId: 'id', input });
    admission.admit('id');
    return tool.execute('id', input, undefined, update, context);
  };
  return { call, update, admission };
}
it('discards retained progress callbacks once the tool has settled', async () => {
  let emit: Parameters<ToolDefinition['execute']>[3];
  const { call, update } = setup(async (_id, _args, _signal, onUpdate) => {
    emit = onUpdate;
    emit?.(output);
    return output;
  });
  await call();
  emit?.(output);
  expect(update).toHaveBeenCalledOnce();
});
it('does not run when the host changed its approval copy', async () => {
  const execute = vi.fn(async () => output);
  const { call } = setup(execute, async (request) => {
    request.input.path = 'another';
    return;
  });
  expect(await call()).toMatchObject({ isError: true });
  expect(execute).not.toHaveBeenCalled();
});
it('drops late updates and results from a cancelled invocation that ignored its signal', async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const { call, update, admission } = setup(async (_id, _args, _signal, onUpdate) => {
    entered.resolve();
    await resume.promise;
    onUpdate?.(output);
    return output;
  });
  const first = call();
  await entered.promise;
  admission.reset();
  resume.resolve();
  expect(await first).toMatchObject({
    isError: true,
    details: { errorCode: 'PERMISSION_CHANGED' },
  });
  expect(update).not.toHaveBeenCalled();
});
