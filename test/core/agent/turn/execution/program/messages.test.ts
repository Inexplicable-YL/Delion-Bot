import { it, expect } from 'vitest';
import { ProgramMessages } from '../../../../../../src/core/agent/turn/execution/program/messages';
const entry = { description: '', json: 'null' };
it('rejects malformed storage and over-budget frames without consuming ids', () => {
  const codec = new ProgramMessages(['read'], 100);
  const decode = (value: unknown) => codec.decode(value, () => false);
  const calls = (args: string) => ({ calls: [{ requestId: 1, name: 'read', args }] });
  expect(() => decode(calls('\u20ac'.repeat(700000)))).toThrow(/arguments/);
  expect(decode(calls('null'))).toEqual(calls('null'));
  for (const saved of [
    new Map([['', entry]]),
    new Map([['x'.repeat(129), entry]]),
    new Map([['x', { ...entry, description: 'd'.repeat(257) }]]),
    new Map([['x', { ...entry, json: JSON.stringify('\u20ac'.repeat(700000)) }]]),
    new Map(Array.from({ length: 65 }, (_, i) => [String(i), entry])),
  ]) {
    expect(() => decode({ text: '', isError: false, saved })).toThrow(/storage/);
  }
  expect(() => decode({ text: '', isError: false, saved: new Map(), reads: [0] })).toThrow(
    /storage/,
  );
  expect(
    decode({ text: 'ok', isError: false, saved: new Map([['x', entry]]), reads: ['x'] }),
  ).toMatchObject({ reads: ['x'] });
});
