import { expect, it, vi } from 'vitest';
import { RequestPreparation } from '../../../../../src/core/agent/turn/assembly/preparation';
import type { ExecutionMode } from '../../../../../src/core/agent/sandbox/mode';
function environment() {
  const catalog = { epoch: 1, mode: 'full' as ExecutionMode, ptc: true };
  const model = {
    id: 'main',
    api: 'openai-completions' as const,
    baseUrl: 'https://test.example',
    provider: 'mock',
    contextWindow: 4096,
  };
  return {
    catalog,
    load: async () => catalog.mode,
    currentMode: () => catalog.mode,
    branch: () => 'head',
    model,
    readScripts: vi.fn(async (_signal: AbortSignal) => ['current']),
  };
}
it('does not record a stale snapshot when permissions change while listing scripts', async () => {
  const env = environment();
  const preparation = new RequestPreparation();
  const publish = vi.fn();
  env.readScripts.mockImplementationOnce(async () => {
    env.catalog.epoch++;
    env.catalog.mode = 'plan';
    return ['stale'];
  });
  await preparation.prepare(env, undefined, (ready) => () => publish(ready));
  expect(publish).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ mode: 'plan', scripts: ['current'], attempts: 2 }),
  );
});
it('leaves an aborted preparation unpublished and refreshes on retry', async () => {
  const env = environment();
  const preparation = new RequestPreparation();
  const publish = vi.fn();
  const blocked = Promise.withResolvers<string[]>();
  const entered = Promise.withResolvers<void>();
  env.readScripts.mockImplementationOnce(() => {
    entered.resolve();
    return blocked.promise;
  });
  const owner = new AbortController();
  const first = preparation.prepare(env, owner.signal, () => publish);
  await entered.promise;
  owner.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  await preparation.prepare(env, undefined, () => publish);
  blocked.resolve(['stale']);
  expect(publish).toHaveBeenCalledOnce();
  expect(env.readScripts).toHaveBeenCalledTimes(2);
});
it('republishes a catalog only after a successful commit in the current generation', async () => {
  const env = environment();
  const preparation = new RequestPreparation();
  await expect(
    preparation.prepare(env, undefined, () => () => {
      throw Error('storage failed');
    }),
  ).rejects.toThrow('storage failed');
  const next = () => preparation.prepare(env, undefined, (ready) => () => ready.scripts);
  expect(await next()).toEqual(['current']);
  expect(await next()).toBeUndefined();
  env.model.contextWindow *= 2;
  expect(await next()).toEqual(['current']);
  preparation.reset();
  expect(await next()).toEqual(['current']);
});
it('abandons stale work after a second request claims publication', async () => {
  const env = environment();
  const preparation = new RequestPreparation();
  const started = Promise.withResolvers<void>();
  env.readScripts.mockImplementationOnce(async (signal) => {
    started.resolve();
    return new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason)),
    );
  });
  const old = vi.fn();
  const first = preparation.prepare(env, undefined, () => old);
  await started.promise;
  const second = preparation.prepare(env, undefined, (ready) => () => ready.scripts);
  await expect(first).rejects.toThrow('superseded');
  expect(await second).toEqual(['current']);
  expect(old).not.toHaveBeenCalled();
});
it('bounds churn without committing an inconsistent branch', async () => {
  const env = environment();
  let head = 0;
  env.branch = () => String(head++);
  const publish = vi.fn();
  await expect(new RequestPreparation().prepare(env, undefined, () => publish)).rejects.toThrow(
    'changed repeatedly',
  );
  expect(publish).not.toHaveBeenCalled();
});
