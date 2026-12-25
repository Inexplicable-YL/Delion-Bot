import { expect, it } from 'vitest';
import {
  batchType,
  envelope,
  packReminders,
  reminderParts,
  type ReminderMessage,
} from '../../../../../src/core/agent/context/system-reminder/batch';
import { wrapSystemReminderBlocks } from '../../../../../src/core/agent/context/system-reminder/blocks';

function part(customType: string, content = envelope('example')): ReminderMessage {
  return {
    role: 'custom',
    customType,
    content,
    details: { revision: 'v1' },
    display: false,
    timestamp: 1,
  };
}

const runtime = part('nisyro-context');
const provider = part('nisyro-reminder-new-provider');

it('round-trips registered formats and new provider names in a single envelope', () => {
  const standalone = wrapSystemReminderBlocks(['notice']);
  const parts = [
    runtime,
    part('nisyro-hook-context', standalone),
    part('nisyro-background-tasks', standalone),
    provider,
  ];
  const batch = packReminders(parts)!;
  expect(reminderParts(batch)).toEqual(parts);
  expect(packReminders([provider])).toBe(provider);
});

it.each(['unknown', 'nisyro-reminder-', batchType, runtime.customType])(
  'rejects invalid batch member %s before storage and when replaying persisted data',
  (customType) => {
    expect(() => packReminders([runtime, part(customType)])).toThrow(customType);
    const batch = packReminders([runtime, provider])!;
    const details = JSON.parse(JSON.stringify(batch.details));
    details.parts[1].customType = customType;
    expect(reminderParts({ ...batch, details })).toEqual([]);
  },
);
