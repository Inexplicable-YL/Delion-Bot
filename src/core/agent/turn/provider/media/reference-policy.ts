import type { ProviderResponse } from '@earendil-works/pi-ai';
import { retryBarrier, snapshotResponse } from '../dispatch/response';
export type ReferenceRejection = 'expired' | 'missing' | 'unsupported' | 'invalid';
const protectedFailures =
  /\b(?:not authorized|unauthorized|not allowed|permission denied|insufficient (?:credits?|quota|funds?)|forbidden|authentication|access denied|rate limit|content policy)\b/i;
const fileSubject =
  /\b(?:file[_ -]?(?:id|reference|url|uri|scheme)|uploaded (?:image|file)|referenced (?:image|file)|file:\/\/|image (?:source|url))\b/i;
const expired =
  /\b(?:expired|no longer valid|past expiration|has been deleted|no longer available)\b/i;
const missing =
  /\b(?:not found|could not find|does not exist|unknown file|missing file|cannot find)\b/i;
const unsupported =
  /\b(?:unsupported|not supported|does not support|only supports? (?:inline|base64)|must be (?:inline|base64))\b/i;
const invalid = /\b(?:invalid|malformed|unrecognized|failed to resolve|cannot resolve)\b/i;
export function referenceRejection(
  message: string | undefined,
  response?: ProviderResponse,
): ReferenceRejection | undefined {
  if (!message) return;
  if (response) {
    const snapshot = snapshotResponse(response);
    if (!snapshot || retryBarrier(snapshot)) return;
    if (![200, 400, 404, 410, 415, 422].includes(snapshot.status)) return;
  }
  const sample = message.slice(0, 8192);
  if (protectedFailures.test(sample)) return;
  const phrases = sample.split(/[\r\n;]+/u);
  for (const phrase of phrases) {
    const subject = fileSubject.exec(phrase);
    if (!subject) continue;
    const clause = phrase.slice(
      Math.max(0, subject.index - 100),
      subject.index + subject[0].length + 190,
    );
    if (expired.test(clause)) return 'expired';
    if (missing.test(clause)) return 'missing';
    if (unsupported.test(clause)) return 'unsupported';
    if (invalid.test(clause)) return 'invalid';
  }
}
interface State {
  until: number;
  rejections: number;
  success: number;
  version: number;
}
export interface ReferenceLease {
  scope: string;
  version: number;
}
export class ReferencePolicy {
  private routes = new Map<string, State>();
  private serial = 0;
  constructor(private clock: () => number = () => performance.now()) {}
  begin(scope: string): ReferenceLease | undefined {
    let state = this.routes.get(scope);
    if (!state) {
      state = { until: 0, rejections: 0, success: 0, version: ++this.serial };
      this.routes.set(scope, state);
      if (this.routes.size > 64) {
        const first = this.routes.keys().next();
        if (!first.done) this.routes.delete(first.value);
      }
    }
    if (this.clock() < state.until) return;
    return { scope, version: state.version };
  }
  current(lease: ReferenceLease) {
    const state = this.routes.get(lease.scope);
    return state?.version === lease.version && state.until <= this.clock();
  }
  accepted(lease: ReferenceLease) {
    const state = this.routes.get(lease.scope);
    if (!state || state.version !== lease.version) return;
    state.success++;
    state.rejections = 0;
  }
  rejected(lease: ReferenceLease, reason: ReferenceRejection) {
    const state = this.routes.get(lease.scope);
    if (!state || state.version !== lease.version) return;
    state.version = ++this.serial;
    state.rejections++;
    const repeated = state.rejections > 1;
    const wait =
      reason === 'unsupported'
        ? 300000
        : reason === 'invalid'
          ? 60000
          : repeated
            ? Math.min(120000, 2000 * 2 ** Math.min(state.rejections, 6))
            : 0;
    state.until = this.clock() + wait;
    return { wait, failures: state.rejections, previouslyAccepted: state.success > 0 };
  }
}
