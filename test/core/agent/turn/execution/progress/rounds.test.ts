import { it, expect } from 'vitest';
import { OperationTree } from '../../../../../../src/core/agent/turn/execution/progress/operations';
import { RoundHistory } from '../../../../../../src/core/agent/turn/execution/progress/rounds';
import { evidenceKey } from '../../../../../../src/core/agent/turn/execution/progress/evidence';
const text = (value: string) => [{ type: 'text', text: value }];
function operation(
  toolCallId: string,
  toolName: string,
  input: unknown,
  parentToolCallId?: string,
) {
  return { toolCallId, toolName, input, parentToolCallId };
}
function nested(value: string, deny = false, wait = false) {
  const tree = new OperationTree();
  const parent = operation('program', 'run_code', { code: 'return 1' });
  const child = operation(
    'child',
    wait ? 'task_output' : 'read',
    wait ? { wait: true } : { path: 'notes' },
    'program',
  );
  tree.start(parent);
  tree.start(child);
  if (deny) tree.deny('child');
  tree.finish({ ...child, isError: deny, content: text(value) });
  tree.finish({ ...parent, isError: false, content: text('1') });
  return tree.settle();
}
it('does not mistake new nested evidence for a repeat when the program returns the same outer value', () => {
  const history = new RoundHistory();
  for (const value of ['one', 'two', 'three', 'three'])
    expect(history.observe(nested(value))).toBeUndefined();
  expect(history.observe(nested('three'))).toEqual({ period: 1, failed: false, denied: false });
  expect(history.observe(nested('three'))).toBeUndefined();
  expect(history.summary()).toMatchObject({ warnings: 1, nested: 6 });
});
it('preserves nested denials and resets the streak across a real wait', () => {
  const history = new RoundHistory();
  const blocked = () => history.observe(nested('blocked', true));
  blocked();
  blocked();
  expect(history.observe(nested('wait', false, true))).toBeUndefined();
  expect(blocked()).toBeUndefined();
  expect(blocked()).toBeUndefined();
  expect(blocked()).toMatchObject({ denied: true, failed: true });
  expect(history.summary().waits).toBe(1);
});
it('counts simultaneously repeated reads as one round and uses submission order instead of completion order', () => {
  const history = new RoundHistory();
  const round = (reverse: boolean) => {
    const tree = new OperationTree();
    const calls = Array.from({ length: 8 }, (_, i) =>
      operation(String(i), 'read', { path: 'file' + i }),
    );
    for (const call of calls) tree.start(call);
    for (const call of reverse ? calls.toReversed() : calls)
      tree.finish({ ...call, content: text('result'), isError: false });
    return history.observe(tree.settle());
  };
  expect(round(true)).toBeUndefined();
  expect(round(false)).toBeUndefined();
  expect(round(true)).toMatchObject({ period: 1 });
});
it('recognizes multi-round cycles once and distinguishes changed binary results', () => {
  const history = new RoundHistory();
  const samples = [];
  for (const data of ['A', 'B', 'A', 'B', 'A', 'B', 'A', 'B']) {
    const tree = new OperationTree();
    tree.finish({
      ...operation('x', 'read', { path: 'screen' }),
      content: [{ type: 'image', data, mimeType: 'image/png' }],
      isError: false,
    });
    const signal = history.observe(tree.settle());
    if (signal) samples.push(signal);
  }
  expect(samples).toEqual([{ period: 2, denied: false, failed: false }]);
});
it('prefers the result actually delivered to the model after a post-tool patch', () => {
  const history = new RoundHistory();
  for (const value of ['one', 'two', 'three']) {
    const tree = new OperationTree();
    const call = operation('a', 'read', {});
    tree.finish({ ...call, content: text('original'), isError: false });
    tree.terminal({ ...call, content: text(value), isError: false });
    expect(history.observe(tree.settle())).toBeUndefined();
  }
});
it('treats orphan results, cycles and abandoned calls as barriers rather than proof of repeated execution', () => {
  const tree = new OperationTree();
  tree.finish({ ...operation('a', 'write', {}, 'unknown'), content: text('ok'), isError: false });
  expect(tree.settle().incomplete).toBe(true);
  tree.start(operation('a', 'read', {}));
  expect(tree.settle().incomplete).toBe(true);
  for (const [id, parent] of [
    ['a', 'b'],
    ['b', 'a'],
  ] as const)
    tree.finish({ ...operation(id, 'read', {}, parent), content: text('ok'), isError: false });
  expect(tree.settle().incomplete).toBe(true);
});
it('uses structural values without calling getters or retaining unsafe payloads', () => {
  expect(evidenceKey({ b: 2, a: 1 })).toBe(evidenceKey({ a: 1, b: 2 }));
  let called = false;
  expect(
    evidenceKey({
      get data() {
        called = true;
        return 'value';
      },
    }),
  ).toBeUndefined();
  expect(called).toBe(false);
  const cycle: unknown[] = [];
  cycle.push(cycle);
  expect(evidenceKey(cycle)).toBeUndefined();
  const edge = 'x'.repeat(36000);
  expect(evidenceKey(edge + 'A' + edge)).not.toBe(evidenceKey(edge + 'B' + edge));
});
