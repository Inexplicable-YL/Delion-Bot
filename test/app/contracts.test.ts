import { expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const state = vi.hoisted(() => ({
  invoke: vi.fn(async () => undefined),
  on: vi.fn(),
  removeListener: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcRenderer: { invoke: state.invoke, on: state.on, removeListener: state.removeListener },
}));

import { agentContract } from '../../src/core/protocol/agent';
import { capabilitiesContract } from '../../src/core/protocol/capabilities';
import { channelsOf, eventChannelsOf } from '../../src/core/protocol/contract';
import { llmContract } from '../../src/core/protocol/llm';
import { bridge } from '../../src/app/preload/bridge';
import { contracts } from '../../src/app/contracts';
import { modules } from '../../src/app/modules';

const scriptsRoot = fileURLToPath(new URL('../../scripts', import.meta.url));

it('preload 放行的契约与主进程注册的模块契约一一对应', () => {
  expect(contracts).toEqual([
    agentContract,
    llmContract,
    capabilitiesContract,
    ...modules.flatMap((module) => (module.ipc ? [module.ipc.contract] : [])),
  ]);
});

it('preload 只转发已登记的通道', async () => {
  const [channel] = contracts.flatMap(channelsOf);
  await bridge.invoke(channel!, 'x');
  expect(state.invoke).toHaveBeenCalledWith(channel, 'x');
  await expect(bridge.invoke('legacy:unregistered', null)).rejects.toThrow('未启用');
});

it('preload 只放行已登记的事件，并在取消订阅时移除同一个监听器', () => {
  const [channel] = contracts.flatMap(eventChannelsOf);
  const listener = vi.fn();
  const unsubscribe = bridge.subscribe(channel!, listener);
  expect(state.invoke).toHaveBeenCalledWith('contract:subscribe');
  const [registered, handler] = state.on.mock.calls[0]!;
  expect(registered).toBe(channel);
  handler({}, { payload: 1 });
  expect(listener).toHaveBeenCalledWith({ payload: 1 });
  unsubscribe();
  expect(state.removeListener).toHaveBeenCalledWith(channel, handler);
  expect(() => bridge.subscribe('legacy:event', () => {})).toThrow('未登记的事件');
});

it('冒烟脚本只调用已登记的通道', () => {
  const registered = new Set(contracts.flatMap(channelsOf));
  const called = readdirSync(scriptsRoot, { encoding: 'utf8', recursive: true })
    .filter((name) => name.endsWith('.cjs') || name.endsWith('.ts'))
    .flatMap((name) =>
      [...readFileSync(join(scriptsRoot, name), 'utf8').matchAll(/bridge\.invoke\('([^']+)'/g)].map(
        (match) => match[1]!,
      ),
    );
  expect(called.filter((channel) => !registered.has(channel))).toEqual([]);
});
