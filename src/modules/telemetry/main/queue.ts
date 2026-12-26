import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Change, Status } from '../contract';
import {
  capacity,
  channels,
  channelFor,
  disabled,
  destination,
  eventSchema,
  type UsageEvent,
} from './events';
import { upload } from './upload';
import { schema } from '../data/schema';

const batchSize = 32;
const maxFailures = 6;
const batchSchema = z
  .strictObject({
    id: z.uuidv4().lowercase(),
    channel: z.enum(channels),
    events: z.array(eventSchema).min(1).max(batchSize),
    sealed: z.boolean(),
    failures: z.int().min(0).lt(maxFailures),
    due: z.int().nonnegative(),
  })
  .refine((batch) => batch.events.every((event) => channelFor[event.name] === batch.channel));
type Batch = z.infer<typeof batchSchema>;
const preferences = z.strictObject({
  install: z.uuidv4().lowercase().nullable(),
  destination: z.string().nullable(),
  full: z.boolean(),
  batches: z.array(z.unknown()).max(capacity),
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

export class UploadQueue {
  private readonly db: DatabaseSync;
  private state = initial();
  private timer?: NodeJS.Timeout;
  private active?: { batch: Batch; controller: AbortController };
  private stopped = false;
  private readonly url: string | null;

  constructor(
    path: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly send: typeof fetch = fetch,
  ) {
    this.url = destination(env.NISYRO_TELEMETRY_URL);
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
    if (row) {
      const saved = preferences.parse(JSON.parse(String(row.state)));
      if (!saved.install || (this.url && this.url !== saved.destination)) {
        this.commit({ ...saved, destination: this.url, batches: [] });
      } else {
        let remaining = capacity;
        const batches = saved.batches.flatMap((raw) => {
          const parsed = batchSchema.safeParse(raw);
          if (
            !parsed.success ||
            (parsed.data.channel === 'session' && !saved.full) ||
            disabled(this.env) ||
            parsed.data.events.length > remaining
          )
            return [];
          remaining -= parsed.data.events.length;
          return [parsed.data];
        });
        this.state = { ...saved, batches };
        if (batches.length !== saved.batches.length) this.commit(this.state);
      }
    }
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
    this.commit({ ...this.state, install: randomUUID(), batches: [] });
    this.schedule();
  }

  change({ full }: Change) {
    if (disabled(this.env)) return this.status();
    if (!full && this.active?.batch.channel === 'session') this.active.controller.abort();
    this.commit({
      ...this.state,
      full,
      batches: full
        ? this.state.batches
        : this.state.batches.filter((b) => b.channel !== 'session'),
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
    if (
      (channel === 'session' && !full) ||
      batches.reduce((sum, b) => sum + b.events.length, 0) >= capacity
    )
      return;
    const pending = batches.find(
      (b) => b.channel === channel && !b.sealed && b.events.length < batchSize,
    );
    const next = pending
      ? batches.map((b) => (b === pending ? { ...b, events: [...b.events, event] } : b))
      : [
          ...batches,
          {
            id: randomUUID(),
            channel,
            events: [event],
            sealed: false,
            failures: 0,
            due: Date.now() + 1000,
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
    this.timer = setTimeout(
      () => {
        void this.deliver(batch).catch(() => this.close());
      },
      Math.max(0, batch.due - Date.now()),
    );
    this.timer.unref();
  }

  private async deliver(batch: Batch) {
    if (
      !this.url ||
      this.stopped ||
      disabled(this.env) ||
      (batch.channel === 'session' && !this.state.full)
    )
      return;
    const controller = new AbortController();
    this.active = { batch, controller };
    if (!batch.sealed)
      this.commit({
        ...this.state,
        batches: this.state.batches.map((b) => (b === batch ? { ...b, sealed: true } : b)),
      });
    const body = JSON.stringify({
      install_id: this.state.install,
      batch_id: batch.id,
      events: batch.events,
    });
    const sent = await upload(this.url, body, controller, this.send).catch(() => false);
    this.active = undefined;
    if (this.stopped) return;
    if (!controller.signal.aborted) {
      const batches = this.state.batches.filter((b) => b.id !== batch.id);
      const failures = batch.failures + 1;
      if (!sent && failures < maxFailures)
        batches.push({
          ...batch,
          sealed: true,
          failures,
          due: Date.now() + 1000 * 2 ** (failures - 1),
        });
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
