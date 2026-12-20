import { expect, it, vi } from 'vitest';
import { BpeCounter, Tokenizer } from '../../../src/app/main/tokenizer';

it('uses the matching vocabulary across simultaneous model selections and counts special markers as literal text', async () => {
  const tokenizer = new Tokenizer();
  await Promise.all(['gpt-4o', 'gpt-4', 'gpt-4.1'].map((id) => tokenizer.prepare(id)));
  const modern = tokenizer.counter('gpt-4o')!;
  const legacy = tokenizer.counter('openai/gpt-4-turbo-2024-04-09')!;
  const text =
    '\u4eca\u5929\u7684\u4e0a\u4e0b\u6587\ud83d\udc69\u200d\ud83d\udcbb\nconst x = 42; <|endoftext|>';
  const options = { disallowedSpecial: new Set<string>() };
  const current = await import('gpt-tokenizer/encoding/o200k_base');
  const prior = await import('gpt-tokenizer/encoding/cl100k_base');
  expect(modern.count(text)).toBe(current.encode(text, options).length);
  expect(legacy.count(text)).toBe(prior.encode(text, options).length);
  expect(legacy.count(text)).not.toBe(modern.count(text));
  expect(tokenizer.counter('gpt-4.1')?.count(text)).toBe(modern.count(text));
  for (const sample of [
    'a'.repeat(8192),
    'prefix' + '123'.repeat(30000),
    ' '.repeat(65536),
    '\u4e2d'.repeat(8192),
    '\u4e2d\u6587 123456789 \u4e2d\u6587'.repeat(6000),
  ])
    expect(modern.count(sample)).toBe(current.encode(sample).length);
});

it('bounds cold work, reuses repeated chunks, and retries transient failures without caching the byte fallback', () => {
  const encode = vi
    .fn((value: string) => {
      expect(value.isWellFormed()).toBe(true);
      return 5;
    })
    .mockImplementationOnce(() => {
      throw Error('unavailable');
    });
  const counter = new BpeCounter('o200k_base', encode);
  const text = 'x'.repeat(16383) + '\ud83c\udf0d';
  expect(counter.count(text)).toBe(16383 + 5);
  expect(counter.count(text)).toBe(10);
  expect(counter.count(text)).toBe(10);
  expect(encode).toHaveBeenCalledTimes(3);
  const repeated = 'a'.repeat(16384 * 64);
  expect(counter.count(repeated)).toBe(64 * 5);
  expect(encode).toHaveBeenCalledTimes(4);
  const distinct = Array.from({ length: 64 }, (_, i) => String(i).padEnd(16384, 'x')).join('');
  const cold = counter.count(distinct);
  expect(cold).toBe(32 * (16384 + 5));
  expect(counter.count(distinct)).toBe(cold);
});
