import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Change, Status } from '../contract';
import {
  capacity,
  channelFor,
  disabled,
  destination,
  eventSchema,
  turnBatchSize,
  turnCapacity,
  turnSchema,
  turnsDestination,
  type TurnTelemetry,
  type UsageEvent,
} from './events';
import { upload, type UploadOutcome } from './upload';
import { schema } from '../data/schema';

const batchSize = 32;
const maxFailures = 6;
export const maxBatchAgeMs = 7 * 24 * 60 * 60 * 1000;

const eventBatchSchema = z
  .strictObject({
    id: z.uuidv4().lowercase(),
    channel: z.enum(['basic', 'session']),
    events: z.array(eventSchema).min(1).max(batchSize),
    sealed: z.boolean(),
    failures: z.int().min(0).lt(maxFailures),
    due: z.int().nonnegative(),
    createdAt: z.int().nonnegative().optional(),
  })
  .refine((batch) => batch.events.every((event) => channelFor[event.name] === batch.channel));

const turnBatchSchema = z.strictObject({
  id: z.uuidv4().lowercase(),
  channel: z.literal('turn'),
  turns: z.array(turnSchema).min(1).max(turnBatchSize),
  sealed: z.boolean(),
  failures: z.int().min(0).lt(maxFailures),
  due: z.int().nonnegative(),
  createdAt: z.int().nonnegative().optional(),
});

const batchSchema = z.union([eventBatchSchema, turnBatchSchema]);
type Batch = z.infer<typeof batchSchema>;

const preferences = z.strictObject({
  install: z.uuidv4().lowercase().nullable(),
  destination: z.string().nullable(),
  full: z.boolean(),
  batches: z.array(z.unknown()).max(capacity + turnCapacity),
});
type State = Omit<z.infer<typeof preferences>, 'batches'> & { batches: Batch[] };

function initial(): State {
  return {
    install: null,
    destination: null,
    full: true,
    batches: [],
  };
}

function parseSavedState(raw: string): z.infer<typeof preferences> | undefined {
  try {
    const parsed = preferences.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch (error) {
    void error;
    return undefined;
  }
}

function isExpired(batch: Batch, now: number): boolean {
  return batch.createdAt !== undefined && now - batch.createdAt > maxBatchAgeMs;
}

function isOptionalChannel(channel: Batch['channel']): boolean {
  return channel === 'session' || channel === 'turn';
}

export class UploadQueue {
  private readonly db: DatabaseSync;
  private state = initial();
  private timer?: NodeJS.Timeout;
  private active?: { batch: Batch; controller: AbortController };
  private stopped = false;
  private cooldownUntil = 0;
  private powDifficulty?: number;
  private readonly url: string | null;
  private readonly turnsUrl: string | null;

  constructor(
    path: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly send: typeof fetch = fetch,
  ) {
    this.url = destination(env.NISYRO_TELEMETRY_URL);
    this.turnsUrl = turnsDestination(env.NISYRO_TELEMETRY_URL);
    this.db = new DatabaseSync(path);
    try {
      this.restore();
      this.schedule();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private restore() {
    this.db.exec(schema);
    const row = this.db.prepare('SELECT state FROM telemetry WHERE id=1').get();
    if (!row) return;
    const saved = parseSavedState(String(row.state));
    if (!saved) {
      this.commit(initial());
      return;
    }
    if (!saved.install || (this.url && this.url !== saved.destination)) {
      this.commit({ ...saved, destination: this.url, batches: [] });
      return;
    }
    const now = Date.now();
    let remainingEvents = capacity;
    let remainingTurns = turnCapacity;
    const batches = saved.batches.flatMap<Batch>((raw) => {
      const parsed = batchSchema.safeParse(raw);
      if (
        !parsed.success ||
        (isOptionalChannel(parsed.data.channel) && !saved.full) ||
        disabled(this.env) ||
        isExpired(parsed.data, now)
      )
        return [];
      if (parsed.data.channel === 'turn') {
        if (parsed.data.turns.length > remainingTurns) return [];
        remainingTurns -= parsed.data.turns.length;
        return [parsed.data];
      }
      if (parsed.data.events.length > remainingEvents) return [];
      remainingEvents -= parsed.data.events.length;
      return [parsed.data];
    });
    this.state = { ...saved, batches };
    if (batches.length !== saved.batches.length) this.commit(this.state);
  }

  status(): Status {
    return {
      full: this.state.full,
      blocked: disabled(this.env),
      initialized: Boolean(this.state.install),
    };
  }

  private commit(next: State) {
    this.db.prepare('INSERT OR REPLACE INTO telemetry VALUES(1,?)').run(JSON.stringify(next));
    this.state = next;
  }

  reset() {
    if (!this.state.install) return;
    this.active?.controller.abort();
    this.cooldownUntil = 0;
    this.powDifficulty = undefined;
    this.commit({ ...this.state, install: randomUUID(), batches: [] });
    this.schedule();
  }

  change({ full }: Change) {
    if (disabled(this.env)) return this.status();
    if (!full && this.active && isOptionalChannel(this.active.batch.channel)) {
      this.active.controller.abort();
    }
    this.commit({
      ...this.state,
      full,
      batches: full
        ? this.state.batches
        : this.state.batches.filter((b) => !isOptionalChannel(b.channel)),
    });
    this.schedule();
    return this.status();
  }

  track(input: UsageEvent) {
    if (this.stopped || !this.url || disabled(this.env)) return;
    const result = eventSchema.safeParse(input);
    if (!result.success) return;
    const event = result.data;
    const channel = channelFor[event.name];
    const { full, batches } = this.state;
    const queuedEvents = batches.reduce(
      (sum, b) => (b.channel === 'turn' ? sum : sum + b.events.length),
      0,
    );
    if ((channel === 'session' && !full) || queuedEvents >= capacity) return;
    const now = Date.now();
    const pending = batches.find(
      (b) => b.channel === channel && !b.sealed && b.events.length < batchSize,
    );
    const next: Batch[] =
      pending && pending.channel !== 'turn'
        ? batches.map((b) => {
            if (b !== pending) return b;
            const events = [...pending.events, event];
            const sealed = events.length >= batchSize;
            return {
              ...pending,
              events,
              sealed,
              due: sealed ? Math.min(pending.due, now) : pending.due,
            };
          })
        : [
            ...batches,
            {
              id: randomUUID(),
              channel,
              events: [event],
              sealed: false,
              failures: 0,
              due: now + 1000,
              createdAt: now,
            },
          ];
    this.commit({
      ...this.state,
      install: this.state.install ?? randomUUID(),
      destination: this.url,
      batches: next,
    });
    this.schedule();
  }

  trackTurn(input: TurnTelemetry) {
    if (this.stopped || !this.turnsUrl || !this.url || disabled(this.env)) return;
    const { full, batches } = this.state;
    if (!full) return;
    const result = turnSchema.safeParse(input);
    if (!result.success) return;
    const turn = result.data;
    const queuedTurns = batches.reduce(
      (sum, b) => (b.channel === 'turn' ? sum + b.turns.length : sum),
      0,
    );
    if (queuedTurns >= turnCapacity) return;
    const now = Date.now();
    const pending = batches.find(
      (b) => b.channel === 'turn' && !b.sealed && b.turns.length < turnBatchSize,
    );
    const next: Batch[] =
      pending && pending.channel === 'turn'
        ? batches.map((b) => {
            if (b !== pending || b.channel !== 'turn') return b;
            const turns = [...b.turns, turn];
            const sealed = turns.length >= turnBatchSize;
            return {
              ...b,
              turns,
              sealed,
              due: sealed ? Math.min(b.due, now) : b.due,
            };
          })
        : [
            ...batches,
            {
              id: randomUUID(),
              channel: 'turn',
              turns: [turn],
              sealed: false,
              failures: 0,
              due: now + 1000,
              createdAt: now,
            },
          ];
    this.commit({
      ...this.state,
      install: this.state.install ?? randomUUID(),
      destination: this.url,
      batches: next,
    });
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (this.stopped || this.active || !this.url || disabled(this.env)) return;
    const batch = this.state.batches.reduce<Batch | undefined>(
      (a, b) => (!a || b.due < a.due ? b : a),
      undefined,
    );
    if (!batch) return;
    const target = Math.max(batch.due, this.cooldownUntil);
    this.timer = setTimeout(
      () => {
        void this.deliver(batch).catch(() => this.close());
      },
      Math.max(0, target - Date.now()),
    );
    this.timer.unref();
  }

  private async deliver(batch: Batch) {
    const endpoint = batch.channel === 'turn' ? this.turnsUrl : this.url;
    if (
      !endpoint ||
      this.stopped ||
      disabled(this.env) ||
      (isOptionalChannel(batch.channel) && !this.state.full)
    )
      return;
    if (isExpired(batch, Date.now())) {
      this.commit({
        ...this.state,
        batches: this.state.batches.filter((b) => b.id !== batch.id),
      });
      this.schedule();
      return;
    }
    const controller = new AbortController();
    this.active = { batch, controller };
    if (!batch.sealed)
      this.commit({
        ...this.state,
        batches: this.state.batches.map((b) => (b === batch ? { ...b, sealed: true } : b)),
      });
    const body =
      batch.channel === 'turn'
        ? JSON.stringify({
            install_id: this.state.install,
            batch_id: batch.id,
            turns: batch.turns,
          })
        : JSON.stringify({
            install_id: this.state.install,
            batch_id: batch.id,
            events: batch.events,
          });
    let outcome: UploadOutcome;
    try {
      outcome = await upload(endpoint, body, controller, this.send, this.powDifficulty);
    } catch (error) {
      void error;
      outcome = { kind: 'retry' };
    }
    if (this.active?.controller === controller) this.active = undefined;
    if (this.stopped) return;
    if (outcome.kind !== 'drop' && outcome.difficulty !== undefined) {
      this.powDifficulty = outcome.difficulty;
    }
    if (!controller.signal.aborted) {
      const batches = this.state.batches.filter((b) => b.id !== batch.id);
      if (outcome.kind === 'retry') {
        const now = Date.now();
        if (outcome.cooldownMs !== undefined) {
          this.cooldownUntil = Math.max(this.cooldownUntil, now + outcome.cooldownMs);
        }
        const failures = batch.failures + 1;
        if (failures < maxFailures) {
          const backoffDue = now + 1000 * 2 ** (failures - 1);
          const retryDue = outcome.retryAfterMs !== undefined ? now + outcome.retryAfterMs : 0;
          batches.push({
            ...batch,
            sealed: true,
            failures,
            due: Math.max(backoffDue, retryDue),
          });
        }
      }
      this.commit({ ...this.state, batches });
    }
    this.schedule();
  }

  close() {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    this.active?.controller.abort();
    this.db.close();
  }
}
