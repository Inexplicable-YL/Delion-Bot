import { wireStamp } from './transcript/transaction';
import { channel } from 'node:diagnostics_channel';
import type { Api, Model } from '@earendil-works/pi-ai';
import { attachmentPlan } from './attachment-plan';
import { fileRoute, type FileTransport } from './file-route';
import { UploadPool } from './upload-pool';
export type { FileTransport } from './file-route';
const transfers = channel('nisyro.agent.request.attachments');
export class RequestPayload {
  private readonly pool = new UploadPool();
  constructor(private config?: FileTransport) {}
  async patch(model: Model<Api>, payload: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    const route = fileRoute(this.config, model);
    if (!route) return;
    const revision = wireStamp(payload);
    if (!revision) return;
    const plan = attachmentPlan(payload);
    if (!plan) return;
    const started = performance.now();
    const phase = { uploaded: 0, shared: 0, cached: 0 };
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(15000);
    const group = AbortSignal.any([controller.signal, signal, deadline]);
    const references = new Map<string, string>();
    let published = false;
    const remaining = plan.attachments.values();
    const worker = async () => {
      while (!group.aborted) {
        const item = remaining.next();
        if (item.done) return;
        const ref = await this.pool.reference(route, item.value, group);
        if (!ref) {
          controller.abort();
          return;
        }
        references.set(item.value.key, ref.url);
        phase[ref.source]++;
      }
    };
    try {
      const outcomes = await Promise.allSettled(
        Array.from({ length: Math.min(plan.attachments.length, 3) }, worker),
      );
      signal.throwIfAborted();
      if (group.aborted || outcomes.some((outcome) => outcome.status === 'rejected')) return;
      if (fileRoute(this.config, model)?.scope !== route.scope) return;
      if (wireStamp(payload) !== revision) return;
      const patched = plan.publish(references);
      published = !!patched;
      return patched;
    } finally {
      controller.abort();
      if (transfers.hasSubscribers)
        transfers.publish({
          ...phase,
          images: plan.occurrences,
          unique: plan.attachments.length,
          encodedBytes: plan.bytes,
          elapsedMs: Math.round(performance.now() - started),
          outcome: signal.aborted
            ? 'cancelled'
            : deadline.aborted
              ? 'timeout'
              : published
                ? 'published'
                : 'inline',
        });
    }
  }
}
