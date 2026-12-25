import { it, expect, vi } from 'vitest';
import { SteeringSequence } from '../../../../../../src/core/agent/turn/runner/input/sequence';
function setup() {
  const sequence = new SteeringSequence('session', 'turn');
  const reject = vi.fn();
  const records: string[] = [];
  const add = (name: string, review: () => Promise<void>, publish?: () => Promise<void>) =>
    sequence.enqueue(name, {
      current: () => true,
      inactive: () => Error('closed'),
      reject,
      prepare: async () => {
        records.push('start:' + name);
        await review();
        return name;
      },
      submit: async (value) => {
        records.push('sent:' + value);
        await publish?.();
        return value;
      },
    });
  return { sequence, reject, records, add };
}
it('submits in admission order even if the second hook is faster', async () => {
  const f = setup();
  const pending = Promise.withResolvers<void>();
  const first = f.add('a', () => pending.promise);
  const second = f.add('b', async () => {});
  await Promise.resolve();
  expect(f.records).not.toContain('sent:b');
  pending.resolve();
  await Promise.all([first, second]);
  expect(f.records).toEqual(['start:a', 'sent:a', 'start:b', 'sent:b']);
  expect(f.sequence.pending).toBe(0);
});
it('unblocks the next steer after a rejected hook and refuses duplicate ids', async () => {
  const f = setup();
  const first = f.add('a', async () => {
    throw Error('denied');
  });
  const duplicate = f.add('a', async () => {});
  const second = f.add('b', async () => {});
  await expect(duplicate).rejects.toThrow('closed');
  await expect(first).rejects.toThrow('denied');
  await expect(second).resolves.toBe('b');
  expect(f.reject).toHaveBeenCalledExactlyOnceWith('a');
});
it('cancels a stalled hook on withdrawal and does not send its late reply', async () => {
  const f = setup();
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const first = f.add('a', () => {
    started.resolve();
    return pending.promise;
  });
  await started.promise;
  expect(f.sequence.withdraw()).toEqual(['a']);
  await expect(first).rejects.toBeDefined();
  pending.resolve();
  await f.add('b', async () => {});
  expect(f.records).toEqual(['start:a', 'start:b', 'sent:b']);
});
it('drains submissions already handed to the runtime before settlement', async () => {
  const f = setup();
  const sent = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const first = f.add(
    'a',
    async () => {},
    () => {
      sent.resolve();
      return pending.promise;
    },
  );
  const next = f.add('b', async () => {});
  await sent.promise;
  const drained = vi.fn();
  const closing = f.sequence.seal().then(drained);
  await expect(next).rejects.toBeDefined();
  expect(drained).not.toHaveBeenCalled();
  pending.resolve();
  await first;
  await closing;
  expect(drained).toHaveBeenCalledOnce();
  expect(f.records).not.toContain('sent:b');
});

it('does not leapfrog an in-flight submission when intermediate waiters withdraw', async () => {
  const f = setup();
  const sent = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const first = f.add(
    'first',
    async () => {},
    () => {
      sent.resolve();
      return pending.promise;
    },
  );
  await sent.promise;
  const removed = f.add('withdrawn', async () => {});
  expect(f.sequence.withdraw()).toEqual(['withdrawn']);
  await expect(removed).rejects.toBeDefined();
  const last = f.add('last', async () => {});
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(f.records).not.toContain('start:last');
  pending.resolve();
  await Promise.all([first, last]);
  expect(f.records).toEqual(['start:first', 'sent:first', 'start:last', 'sent:last']);
});
