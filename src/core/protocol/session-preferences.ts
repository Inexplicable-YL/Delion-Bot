import { z } from 'zod';

const modelChoice = z
  .object({ providerId: z.string().min(1), model: z.string().min(1) })
  .nullable();

export const personalizationSchema = z.object({
  about: z.string().trim().max(2000),
  useMemory: z.boolean(),
  autoMemory: z.boolean(),
  memoryModel: modelChoice,
  summary: z.string().trim().max(2000),
});
export type Personalization = z.infer<typeof personalizationSchema>;

export const sessionPreferencesSchema = z.object({
  defaultModel: modelChoice,
  permission: z.enum(['plan', 'approval', 'auto-approval']),
  generateTitle: z.boolean(),
  goalRounds: z.int().min(1).max(256),
  backgroundLimit: z.int().min(1).max(10),
  subagentLimit: z.int().min(1).max(16),
  stopSubagents: z.boolean(),
  stopCommands: z.boolean(),
  notifyProgress: z.boolean(),
  retries: z.int().min(0).max(10),
  retryDelay: z.int().min(1).max(60),
  autoCompact: z.boolean(),
  keepRecentTokens: z.int().min(1000).max(100000),
});

export type SessionPreferences = z.infer<typeof sessionPreferencesSchema>;

export const defaultSessionPreferences: SessionPreferences = {
  defaultModel: null,
  permission: 'auto-approval',
  generateTitle: true,
  goalRounds: 256,
  backgroundLimit: 10,
  subagentLimit: 16,
  stopSubagents: false,
  stopCommands: false,
  notifyProgress: true,
  retries: 3,
  retryDelay: 2,
  autoCompact: true,
  keepRecentTokens: 20000,
};
