import type { AttemptOutcome } from '../attempts';
import { Distribution } from '../activity';
const times = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 5000, 10000, 15000, 30000];
export class DispatchSummary {
  private captured = 0;
  private headerCount = 0;
  private invalidResponses = 0;
  private repeatedResponses = 0;
  private blocked = 0;
  private late = 0;
  private failures = 0;
  private cancelled = 0;
  private unpublished = 0;
  private replaced = 0;
  private transformed = 0;
  private published = 0;
  private uploads = 0;
  private cached = 0;
  private shared = 0;
  private inline = 0;
  private timeouts = 0;
  private changedUploads = 0;
  private cancelledUploads = 0;
  private submissions = 0;
  private images = 0;
  private unique = 0;
  private bytes = 0;
  private referenced = 0;
  private frames = 0;
  private visible = 0;
  private reasoning = 0;
  private arguments = 0;
  private suppressed = 0;
  private incomplete = 0;
  private violations = 0;
  private inconsistent = 0;
  private missing = 0;
  private terminalOnly = 0;
  private changed = 0;
  private joined = 0;
  private counts = new Map<string, number>();
  private hook = new Distribution(times);
  private transform = new Distribution(times);
  private upload = new Distribution(times);
  private firstEvent = new Distribution(times);
  private preparation = new Distribution(times);
  record(event: AttemptOutcome) {
    const delivery = event.delivery;
    if (delivery) {
      const { reconciliation } = delivery;
      if (reconciliation.terminal && !reconciliation.partial) {
        if (reconciliation.mismatches > 0) this.inconsistent++;
        this.missing += reconciliation.text.missing + reconciliation.calls.missing;
        this.changed += reconciliation.text.changed;
        this.terminalOnly += reconciliation.text.terminalOnly;
        this.joined += reconciliation.text.joinedSurrogates;
      }
      this.frames += delivery.frames;
      this.visible += delivery.visibleBytes;
      this.reasoning += delivery.thinkingBytes;
      this.arguments += delivery.argumentBytes;
      this.suppressed += delivery.suppressed;
      if (!delivery.terminal) this.incomplete++;
      if (delivery.violation) {
        this.violations++;
        this.counts.set(delivery.violation, (this.counts.get(delivery.violation) ?? 0) + 1);
      }
    }
    const dispatch = event.dispatch;
    if (!dispatch) return;
    this.captured++;
    const { ownership, responses, payload, timing, transfer } = dispatch;
    this.headerCount += responses.received;
    this.invalidResponses += responses.invalid;
    this.repeatedResponses += Math.max(0, responses.received - responses.interim - 1);
    if (responses.barrier) this.blocked++;
    this.late += ownership.rejected;
    this.failures += ownership.failed;
    this.cancelled += ownership.cancelled;
    this.unpublished += Math.max(0, ownership.payloads - payload.published);
    this.replaced += payload.replaced;
    this.transformed += payload.repaired;
    this.published += payload.published;
    if (timing.firstEventMs !== undefined) this.firstEvent.record(timing.firstEventMs);
    if (ownership.payloads) {
      this.hook.record(timing.hookMs);
      this.transform.record(timing.transformMs);
      this.preparation.record(timing.hookMs + timing.transformMs + timing.uploadMs);
    }
    if (!transfer) return;
    this.upload.record(transfer.elapsedMs);
    this.submissions++;
    this.uploads += transfer.uploaded;
    this.cached += transfer.cached;
    this.shared += transfer.shared;
    this.images += transfer.images;
    this.unique += transfer.unique;
    this.bytes += transfer.encodedBytes;
    switch (transfer.outcome) {
      case 'published':
        this.referenced += transfer.images;
        break;
      case 'changed':
        this.changedUploads++;
        break;
      case 'inline':
        this.inline++;
        break;
      case 'timeout':
        this.timeouts++;
        break;
      case 'cancelled':
        this.cancelledUploads++;
        break;
    }
  }
  snapshot() {
    return {
      captured: this.captured,
      http: {
        responses: this.headerCount,
        repeated: this.repeatedResponses,
        invalid: this.invalidResponses,
        blocked: this.blocked,
      },
      callbacks: { rejected: this.late, failed: this.failures, cancelled: this.cancelled },
      requests: {
        published: this.published,
        unpublished: this.unpublished,
        replaced: this.replaced,
        repaired: this.transformed,
      },
      uploads: {
        batches: this.submissions,
        images: this.images,
        unique: this.unique,
        duplicates: this.images - this.unique,
        encodedBytes: this.bytes,
        uploaded: this.uploads,
        cached: this.cached,
        shared: this.shared,
        referenced: this.referenced,
        inline: this.inline,
        timedOut: this.timeouts,
        changed: this.changedUploads,
        cancelled: this.cancelledUploads,
      },
      delivery: {
        frames: this.frames,
        visibleBytes: this.visible,
        reasoningBytes: this.reasoning,
        argumentBytes: this.arguments,
        suppressed: this.suppressed,
        incomplete: this.incomplete,
        blocked: this.violations,
        violations: Object.fromEntries(this.counts),
        reconciliation: {
          inconsistent: this.inconsistent,
          missing: this.missing,
          changed: this.changed,
          terminalOnly: this.terminalOnly,
          joinedSurrogates: this.joined,
        },
      },
      timing: {
        providerEvent: this.firstEvent.snapshot(),
        hook: this.hook.snapshot(),
        transform: this.transform.snapshot(),
        upload: this.upload.snapshot(),
        preparation: this.preparation.snapshot(),
      },
    };
  }
}
