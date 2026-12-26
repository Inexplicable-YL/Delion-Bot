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
  maxSingleTurnBytes,
  maxTurnBatchBytes,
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
const flushDelayMs = 200;
const retryScheduleMs = 1000;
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

function turnJsonBytes(turn: TurnTelemetry): number {
  return Buffer.byteLength(JSON.stringify(turn));
}

function turnBatchBytes(turns: readonly TurnTelemetry[]): number {
  let total = 2;
  for (let i = 0; i < turns.length; i++) {
    if (i > 0) total += 1;
    total += turnJsonBytes(turns[i]!);
  }
  return total;
}

export class UploadQueue {
  private readonly db: DatabaseSync;
  private state = initial();
  private timer?: NodeJS.Timeout;
  private flushTimer?: NodeJS.Timeout;
  private dirty = false;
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
    this.persist(next, true);
  }

  private persist(next: State, immediate = false) {
    this.state = next;
    this.dirty = true;
    if (immediate) {
      this.flush();
      return;
    }
    this.scheduleFlush();
  }

  private scheduleFlush() {
    if (this.flushTimer || this.stopped) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flush();
    }, flushDelayMs);
    this.flushTimer.unref();
  }

  private flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    if (!this.dirty) return;
    try {
      this.db
        .prepare('INSERT OR REPLACE INTO telemetry VALUES(1,?)')
        .run(JSON.stringify(this.state));
      this.dirty = false;
    } catch (error) {
      void error;
      this.dirty = true;
      this.scheduleFlush();
    }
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
    let sealedNow = false;
    const next: Batch[] =
      pending && pending.channel !== 'turn'
        ? batches.map((b) => {
            if (b !== pending) return b;
            const events = [...pending.events, event];
            const sealed = events.length >= batchSize;
            if (sealed) sealedNow = true;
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
    this.persist(
      {
        ...this.state,
        install: this.state.install ?? randomUUID(),
        destination: this.url,
        batches: next,
      },
      sealedNow,
    );
    this.schedule();
  }

  trackTurn(input: TurnTelemetry) {
    if (this.stopped || !this.turnsUrl || !this.url || disabled(this.env)) return;
    const { full, batches } = this.state;
    if (!full) return;
    const result = turnSchema.safeParse(input);
    if (!result.success) return;
    const turn = result.data;
    const incomingBytes = turnJsonBytes(turn);
    if (incomingBytes > maxSingleTurnBytes) return;
    const queuedTurns = batches.reduce(
      (sum, b) => (b.channel === 'turn' ? sum + b.turns.length : sum),
      0,
    );
    if (queuedTurns >= turnCapacity) return;
    const now = Date.now();
    const pending = batches.find(
      (b) => b.channel === 'turn' && !b.sealed && b.turns.length < turnBatchSize,
    );
    let sealedNow = false;
    let next: Batch[];
    if (pending && pending.channel === 'turn') {
      const currentBytes = turnBatchBytes(pending.turns);
      if (currentBytes + incomingBytes + 2 <= maxTurnBatchBytes) {
        next = batches.map((b) => {
          if (b !== pending || b.channel !== 'turn') return b;
          const turns = [...b.turns, turn];
          const sealed = turns.length >= turnBatchSize;
          if (sealed) sealedNow = true;
          return {
            ...b,
            turns,
            sealed,
            due: sealed ? Math.min(b.due, now) : b.due,
          };
        });
      } else {
        sealedNow = true;
        next = [
          ...batches.map((b) =>
            b === pending ? { ...b, sealed: true, due: Math.min(b.due, now) } : b,
          ),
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
      }
    } else {
      next = [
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
    }
    this.persist(
      {
        ...this.state,
        install: this.state.install ?? randomUUID(),
        destination: this.url,
        batches: next,
      },
      sealedNow,
    );
    this.schedule();
  }

  private coalesceForDelivery(target: Batch): Batch {
    if (target.sealed || target.failures > 0) return target;
    if (target.channel === 'turn') {
      let mergedTurns = [...target.turns];
      let currentBytes = turnBatchBytes(mergedTurns);
      if (mergedTurns.length >= turnBatchSize || currentBytes >= maxTurnBatchBytes) {
        return target;
      }
      let changed = false;
      const updatedBatches: Batch[] = [];
      for (const candidate of this.state.batches) {
        if (candidate.id === target.id) {
          updatedBatches.push(candidate);
          continue;
        }
        if (candidate.channel !== 'turn' || candidate.sealed || candidate.failures > 0) {
          updatedBatches.push(candidate);
          continue;
        }
        if (mergedTurns.length >= turnBatchSize) {
          updatedBatches.push(candidate);
          continue;
        }
        const leftover: TurnTelemetry[] = [];
        for (const item of candidate.turns) {
          const itemBytes = turnJsonBytes(item);
          if (
            mergedTurns.length < turnBatchSize &&
            currentBytes + itemBytes + 2 <= maxTurnBatchBytes
          ) {
            mergedTurns.push(item);
            currentBytes += itemBytes + 1;
            changed = true;
          } else {
            leftover.push(item);
          }
        }
        if (leftover.length > 0) {
          updatedBatches.push({ ...candidate, turns: leftover });
        }
      }
      if (!changed) return target;
      const nextTarget: Batch = {
        ...target,
        turns: mergedTurns,
        sealed: true,
      };
      this.commit({
        ...this.state,
        batches: updatedBatches.map((b) => (b.id === target.id ? nextTarget : b)),
      });
      return nextTarget;
    }

    let mergedEvents = [...target.events];
    if (mergedEvents.length >= batchSize) return target;
    let changed = false;
    const updatedBatches: Batch[] = [];
    for (const candidate of this.state.batches) {
      if (
        candidate.id === target.id ||
        candidate.channel !== target.channel ||
        candidate.sealed ||
        candidate.failures > 0
      ) {
        updatedBatches.push(candidate);
        continue;
      }
      if (mergedEvents.length >= batchSize) {
        updatedBatches.push(candidate);
        continue;
      }
      const space = batchSize - mergedEvents.length;
      const take = candidate.events.slice(0, space);
      const rest = candidate.events.slice(space);
      if (take.length > 0) {
        mergedEvents = [...mergedEvents, ...take];
        changed = true;
      }
      if (rest.length > 0) {
        updatedBatches.push({ ...candidate, events: rest });
      }
    }
    if (!changed) return target;
    const nextTarget: Batch = {
      ...target,
      events: mergedEvents,
      sealed: true,
    };
    this.commit({
      ...this.state,
      batches: updatedBatches.map((b) => (b.id === target.id ? nextTarget : b)),
    });
    return nextTarget;
  }

  private schedule(delayOverride?: number) {
    clearTimeout(this.timer);
    if (this.stopped || this.active || !this.url || disabled(this.env)) return;
    const batch = this.state.batches.reduce<Batch | undefined>(
      (a, b) => (!a || b.due < a.due ? b : a),
      undefined,
    );
    if (!batch) return;
    const target = Math.max(batch.due, this.cooldownUntil);
    const delay = delayOverride ?? Math.max(0, target - Date.now());
    this.timer = setTimeout(() => {
      void this.deliver(batch).catch((error: unknown) => {
        void error;
        this.active = undefined;
        this.schedule(retryScheduleMs);
      });
    }, delay);
    this.timer.unref();
  }

  private async deliver(initialBatch: Batch) {
    const endpoint = initialBatch.channel === 'turn' ? this.turnsUrl : this.url;
    if (
      !endpoint ||
      this.stopped ||
      disabled(this.env) ||
      (isOptionalChannel(initialBatch.channel) && !this.state.full)
    )
      return;
    if (isExpired(initialBatch, Date.now())) {
      this.commit({
        ...this.state,
        batches: this.state.batches.filter((b) => b.id !== initialBatch.id),
      });
      this.schedule();
      return;
    }
    const batch = this.coalesceForDelivery(initialBatch);
    const controller = new AbortController();
    this.active = { batch, controller };
    if (!batch.sealed || this.dirty)
      this.commit({
        ...this.state,
        batches: this.state.batches.map((b) => (b.id === batch.id ? { ...b, sealed: true } : b)),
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
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    if (this.dirty) {
      try {
        this.db
          .prepare('INSERT OR REPLACE INTO telemetry VALUES(1,?)')
          .run(JSON.stringify(this.state));
        this.dirty = false;
      } catch (error) {
        void error;
      }
    }
    this.active?.controller.abort();
    this.db.close();
  }
}
