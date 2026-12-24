import { expect, it } from 'vitest';
import {
  countTokens,
  extraTokenUnits,
  fallbackTextTokens,
} from '../../../../src/core/agent/context/token-estimator';
import type { TextCounter } from '../../../../src/core/ports';

const cjk = String.fromCodePoint(0x4e2d);

it('estimates CJK text at about one token per character while keeping ASCII behavior', () => {
  const ascii = 'const total = values.reduce((sum, value) => sum + value, 0);';
  expect(fallbackTextTokens(ascii)).toBe(Math.ceil((ascii.length + extraTokenUnits(ascii)) / 4));
  expect(fallbackTextTokens(cjk.repeat(40))).toBe(40);
  expect(fallbackTextTokens('hello ' + cjk.repeat(20))).toBeGreaterThanOrEqual(20);
  expect(fallbackTextTokens('')).toBe(0);
});

it('bounds long symbol runs before calling the tokenizer', () => {
  const calls: string[] = [];
  const counter: TextCounter = {
    encoding: 'test',
    count(text) {
      calls.push(text);
      return text.length;
    },
  };
  expect(countTokens(counter, 'abc')).toBe(3);
  expect(calls).toEqual(['abc']);
  calls.length = 0;
  const long = '!'.repeat(700);
  expect(countTokens(counter, long)).toBe(700);
  expect(calls.length).toBeGreaterThan(1);
  expect(Math.max(...calls.map((value) => value.length))).toBeLessThanOrEqual(256);
});

it('falls back when the tokenizer rejects or returns invalid counts', () => {
  const text = '!'.repeat(700);
  const expected = fallbackTextTokens(text);
  const throwing: TextCounter = {
    encoding: 'test',
    count() {
      throw new Error('unavailable');
    },
  };
  const invalid: TextCounter = { encoding: 'test', count: () => Number.NaN };
  expect(countTokens(throwing, text)).toBe(expected);
  expect(countTokens(invalid, text)).toBe(expected);
  expect(countTokens({ encoding: 'test', count: () => -1 }, 'abc')).toBe(fallbackTextTokens('abc'));
  expect(countTokens(undefined, text)).toBe(expected);
  expect(countTokens(undefined, '')).toBe(0);
});

it('splits oversized alphanumeric runs into bounded segments', () => {
  const text = 'a'.repeat(9000);
  const segments: number[] = [];
  const counter: TextCounter = {
    encoding: 'test',
    count(value) {
      segments.push(value.length);
      return value.length;
    },
  };
  expect(countTokens(counter, text)).toBe(9000);
  expect(segments).toEqual([4096, 4096, 808]);
});
