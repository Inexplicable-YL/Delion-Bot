import { it, expect } from 'vitest';
import { hostPorts } from '../../../src/core/ports';
import { schemaFragment } from '../../../src/core/capabilities/connector-results';

it('pages escaped schema values by the active vocabulary without splitting Unicode', async () => {
  const { tokenizer } = hostPorts();
  await Promise.all(['gpt-4', 'gpt-4o'].map((id) => tokenizer.prepare(id)));
  const value = JSON.stringify({
    description: 'a'.repeat(6000) + '\ud83c\udf0d\n"\u4e0a\u4e0b\u6587'.repeat(300),
  });
  for (const id of ['gpt-4', 'gpt-4o']) {
    const counter = tokenizer.counter(id)!;
    let joined = '';
    for (;;) {
      const { text, next } = schemaFragment(value, joined.length, 512, id);
      expect(text.isWellFormed()).toBe(true);
      expect(text.length).toBeGreaterThan(0);
      expect(counter.count(JSON.stringify(text))).toBeLessThanOrEqual(512);
      joined += text;
      if (next === undefined) break;
      expect(next).toBe(joined.length);
    }
    expect(joined).toBe(value);
  }
});
