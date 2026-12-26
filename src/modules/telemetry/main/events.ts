import { z } from 'zod';

export const capacity = 256;

export const eventSchema = z.discriminatedUnion('name', [
  z.strictObject({ name: z.literal('app_open'), value: z.enum(['launch', 'activate']) }),
  z.strictObject({ name: z.literal('startup'), value: z.enum(['under_2s', '2_to_5s', 'over_5s']) }),
  z.strictObject({ name: z.literal('renderer_exit'), value: z.enum(['crashed', 'oom', 'other']) }),
  z.strictObject({ name: z.literal('turn_result'), value: z.enum(['completed', 'failed']) }),
]);
export type UsageEvent = z.infer<typeof eventSchema>;
export const channels = ['basic', 'session'] as const;
export const channelFor: Record<UsageEvent['name'], (typeof channels)[number]> = {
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

export function disabled(env: NodeJS.ProcessEnv) {
  return [env.NISYRO_DISABLE_TELEMETRY, env.DO_NOT_TRACK].some(
    (value) => value !== undefined && !/^(0|false|off|no)?$/i.test(value.trim()),
  );
}
