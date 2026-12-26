import { z } from 'zod';

export const capacity = 256;
export const turnCapacity = 32;
export const turnBatchSize = 8;
export const maxTurnBatchBytes = 96 * 1024;
export const maxSingleTurnBytes = 112 * 1024;

export const eventSchema = z.discriminatedUnion('name', [
  z.strictObject({ name: z.literal('app_open'), value: z.enum(['launch', 'activate']) }),
  z.strictObject({ name: z.literal('startup'), value: z.enum(['under_2s', '2_to_5s', 'over_5s']) }),
  z.strictObject({ name: z.literal('renderer_exit'), value: z.enum(['crashed', 'oom', 'other']) }),
  z.strictObject({ name: z.literal('turn_result'), value: z.enum(['completed', 'failed']) }),
]);
export type UsageEvent = z.infer<typeof eventSchema>;

const safeLabel = z.string().regex(/^[A-Za-z0-9._:/@-]{1,128}$/);
const safeCode = z.string().regex(/^[A-Za-z0-9_:-]{1,64}$/);
const nonNegInt = z.int().min(0).max(1_000_000_000);

export const toolCategories = [
  'program',
  'connector',
  'command',
  'read',
  'edit',
  'control',
  'other',
] as const;

export const errorStages = ['model', 'tool', 'ptc', 'compaction', 'turn'] as const;

export const turnSchema = z.strictObject({
  source: z.enum(['direct', 'background', 'scheduled', 'subagent']),
  outcome: z.enum([
    'completed',
    'stopped',
    'failed',
    'waiting_input',
    'user_cancelled',
    'goal_budget',
    'hook_halted',
    'repeated_tool',
  ]),
  eval_outcome: z.enum([
    'delivered',
    'incomplete',
    'degraded',
    'waiting_input',
    'failed',
    'stopped',
  ]),
  read_only: z.boolean(),
  provider: safeLabel,
  api: safeLabel,
  model: safeLabel,
  context_window: nonNegInt,
  duration_ms: nonNegInt,
  first_event_ms: nonNegInt,
  first_reply_ms: nonNegInt,
  first_action_ms: nonNegInt,
  model_ms: nonNegInt,
  tools_ms: nonNegInt,
  retry_ms: nonNegInt,
  compaction_ms: nonNegInt,
  idle_ms: nonNegInt,
  overlap_ms: nonNegInt,
  steps: nonNegInt,
  tokens: z.strictObject({
    input: nonNegInt,
    output: nonNegInt,
    cache_read: nonNegInt,
    cache_write: nonNegInt,
    prompt: nonNegInt,
    total: nonNegInt,
    discarded: nonNegInt,
    compaction_input: nonNegInt,
    compaction_output: nonNegInt,
    peak_context: nonNegInt,
  }),
  requests: z.strictObject({
    total: nonNegInt,
    completed: nonNegInt,
    failed: nonNegInt,
    retried: nonNegInt,
    truncated: nonNegInt,
    request_bytes: nonNegInt,
    largest_request_bytes: nonNegInt,
    text_chars: nonNegInt,
    thinking_chars: nonNegInt,
    tool_arg_chars: nonNegInt,
    compaction_runs: nonNegInt,
    compaction_failed: nonNegInt,
    compaction_released_tokens: nonNegInt,
  }),
  tools: z.strictObject({
    total: nonNegInt,
    top_level: nonNegInt,
    nested: nonNegInt,
    completed: nonNegInt,
    failed: nonNegInt,
    denied: nonNegInt,
    interrupted: nonNegInt,
    max_concurrent: nonNegInt,
    busy_ms: nonNegInt,
    combined_ms: nonNegInt,
    max_consecutive_failures: nonNegInt,
    invalid_arguments: nonNegInt,
    arg_bytes: nonNegInt,
    result_bytes: nonNegInt,
    by_tool: z
      .array(
        z.strictObject({
          name: safeLabel,
          category: z.enum(toolCategories),
          calls: nonNegInt,
          nested: nonNegInt,
          failed: nonNegInt,
          denied: nonNegInt,
          duration_ms: nonNegInt,
          input_bytes: nonNegInt,
          output_bytes: nonNegInt,
        }),
      )
      .max(32),
    sequence: z
      .array(
        z.strictObject({
          tool: safeLabel,
          count: nonNegInt.min(1),
          parallel: z.boolean(),
          ptc: z.boolean(),
          ok: z.boolean(),
        }),
      )
      .max(64),
  }),
  ptc: z.strictObject({
    runs: nonNegInt,
    completed: nonNegInt,
    failed: nonNegInt,
    batches: nonNegInt,
    child_calls: nonNegInt,
    parallel_children: nonNegInt,
    serial_children: nonNegInt,
    arg_bytes: nonNegInt,
    reply_bytes: nonNegInt,
    output_bytes: nonNegInt,
    elapsed_ms: nonNegInt,
  }),
  edits: z.strictObject({
    edit_calls: nonNegInt,
    edit_succeeded: nonNegInt,
    write_calls: nonNegInt,
    write_succeeded: nonNegInt,
    input_bytes: nonNegInt,
    output_bytes: nonNegInt,
    added_lines: nonNegInt,
    removed_lines: nonNegInt,
    files_touched: nonNegInt,
  }),
  errors: z
    .array(
      z.strictObject({
        stage: z.enum(errorStages),
        code: safeCode,
        tool: safeLabel.optional(),
        snippet: z.string().min(1).max(1024),
      }),
    )
    .max(4),
});
export type TurnTelemetry = z.infer<typeof turnSchema>;

export const channels = ['basic', 'session', 'turn'] as const;
export const channelFor: Record<UsageEvent['name'], 'basic' | 'session'> = {
  app_open: 'basic',
  startup: 'basic',
  renderer_exit: 'basic',
  turn_result: 'session',
};

export function destination(value: string | undefined) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/v1/usage')
    return null;
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    return null;
  return url.origin + '/v1/usage';
}

export function turnsDestination(value: string | undefined) {
  const base = destination(value);
  if (!base) return null;
  return new URL(base).origin + '/v1/turns';
}

export function disabled(env: NodeJS.ProcessEnv) {
  return [env.NISYRO_DISABLE_TELEMETRY, env.DO_NOT_TRACK].some(
    (value) => value !== undefined && !/^(0|false|off|no)?$/i.test(value.trim()),
  );
}
