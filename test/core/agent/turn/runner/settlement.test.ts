import { expect, it, vi } from 'vitest';
import { TurnCapture } from '../../../../../src/core/agent/turn/runner/capture';
import { TurnSettlement } from '../../../../../src/core/agent/turn/runner/settlement';
it('keeps teardown independent of persistence and reporter failures', async () => {
  const finish = vi.fn();
  const release = vi.fn();
  const report = vi.fn(() => {
    throw Error('diagnostics');
  });
  const scope = new TurnSettlement({
    sessionId: 's',
    turnId: 't',
    current: () => true,
    release,
    finish,
    report,
  });
  scope.record('turn', () => {
    throw Error('write');
  });
  const close = vi.fn(async () => {});
  await scope.perform('close', close);
  expect(() => scope.finish(false)).toThrow('write');
  scope.finish(false);
  for (const fn of [close, report, release, finish]) expect(fn).toHaveBeenCalledOnce();
});
it('keeps the primary failure and leaves replacement turns untouched', () => {
  const release = vi.fn();
  const finish = vi.fn();
  const scope = new TurnSettlement({
    sessionId: 's',
    turnId: 'one',
    current: () => false,
    release,
    finish,
    report: () => {
      throw Error('secondary');
    },
  });
  scope.finish(true);
  expect(release).not.toHaveBeenCalled();
  expect(finish).toHaveBeenCalledOnce();
});
it('waits for one baseline and freezes changes even after a tool shutdown fails', async () => {
  const baseline = Promise.withResolvers<number>();
  const save = vi.fn(async () => {
    throw Error('disk');
  });
  const onSaveError = vi.fn();
  const capture = new TurnCapture({
    sessionId: 's',
    turnId: 't',
    mode: 'project',
    remoteReason: 'remote',
    startChat: vi.fn(),
    baseline: () => baseline.promise,
    save,
    onSaveError,
  });
  const freezeProject = vi.fn(async () => {});
  const endProject = vi.fn(async () => {
    throw Error('close');
  });
  const input = {
    chat: false,
    remote: false,
    child: false,
    endProject,
    freezeProject,
    endChat: vi.fn(),
    freezeChat: vi.fn(),
  };
  void capture.start();
  const pending = capture.settle(input);
  expect(capture.settle(input)).toBe(pending);
  expect(freezeProject).not.toHaveBeenCalled();
  baseline.resolve(17);
  expect(await pending).toBe('close');
  expect(freezeProject).toHaveBeenCalledWith(17, 'close');
  expect(save).toHaveBeenCalledOnce();
  expect(onSaveError).toHaveBeenCalledOnce();
  expect(endProject).toHaveBeenCalledOnce();
});
