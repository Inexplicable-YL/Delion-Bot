import { expect, it } from 'vitest';
import { shortenPtcReturnValue } from '../../../../../src/core/agent/turn/execution/structured-return';
it('keeps failures in the middle of a large result set and exposes omitted intervals', () => {
  const values = Array.from({ length: 300 }, (_, index) => ({
    id: index,
    body: 'lines'.repeat(300),
    status: 'completed',
  }));
  const text = JSON.stringify(
    values.map((value, index) =>
      index === 137
        ? { ...value, status: 'failed', error: { code: 'MISSING', message: 'read failed' } }
        : value,
    ),
  );
  const output = shortenPtcReturnValue(text, 2048);
  expect(output.report.mode).toBe('structured');
  expect(Buffer.byteLength(output.text)).toBeLessThanOrEqual(2048);
  expect(output.text).toContain('MISSING');
  expect(output.text).toContain('"id":137');
  expect(output.text).toContain('omitted');
  expect(() => JSON.parse(output.text)).not.toThrow();
});
it('prioritizes cursor and error metadata that followed many unrelated fields', () => {
  const text = JSON.stringify({
    ...Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['data' + i, 'long'.repeat(80)])),
    error: { code: 'NOT_FOUND' },
    nextOffset: 64,
    toolCallId: 'keep-me',
  });
  const preview = shortenPtcReturnValue(text, 512);
  expect(JSON.parse(preview.text)).toMatchObject({
    nextOffset: 64,
    toolCallId: 'keep-me',
    error: { code: 'NOT_FOUND' },
  });
});
it('does not invent a rounded identifier or split a multibyte character', () => {
  const text =
    '{"id":900719925474099354,"body":' + JSON.stringify('\u{1f603}\t\n"'.repeat(3000)) + '}';
  for (const size of [0, 1, 5, 16, 128, 285, 700, 1900]) {
    const preview = shortenPtcReturnValue(text, size);
    expect(Buffer.byteLength(preview.text)).toBeLessThanOrEqual(size);
    expect(preview.text).not.toContain('\uFFFD');
    if (size > 100) {
      expect(preview.report.mode).toBe('structured');
      expect(JSON.parse(preview.text).id).toBe('900719925474099354');
    }
  }
});
it('preserves short unmodified output and handles untrusted malformed data', () => {
  const text = '   [ 1, 2 ]';
  expect(shortenPtcReturnValue(text, 100).text).toBe(text);
  expect(shortenPtcReturnValue('{'.repeat(5000), 200).report.mode).toBe('head');
});
