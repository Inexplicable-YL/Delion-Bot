import { z } from 'zod';
import { defineContract } from '../../core/protocol/contract';

const change = z.strictObject({ full: z.boolean() });
export type Change = z.infer<typeof change>;

const status = z.strictObject({
  full: z.boolean(),
  blocked: z.boolean(),
  initialized: z.boolean(),
});
export type Status = z.infer<typeof status>;

export const telemetryContract = defineContract('telemetry', {
  status: { input: z.undefined(), output: status },
  change: { input: change, output: status },
});
