import { channel } from 'node:diagnostics_channel';
import { InvalidChildResult, inspectChildResult } from './child-result';
const reports = channel('nisyro.agent.program.children');
interface Call {
  request: number;
  index: number;
  started: number;
  bytes: number;
  phase: 'running' | 'returned' | 'delivered' | 'invalid';
  error?: boolean;
  elapsed?: number;
  id?: string;
}
export class ProgramReceipts {
  private readonly calls = new Map<number, Call>();
  private readonly activeIds = new Set<string>();
  private readonly retainedIds = new Set<string>();
  private sequence = 0;
  private reserveIdentity(id: string) {
    if (this.activeIds.has(id)) throw new InvalidChildResult('identity');
    this.activeIds.add(id);
    let key = id;
    while (this.retainedIds.has(key)) key = id + '#' + ++this.sequence;
    this.retainedIds.add(key);
    return key;
  }
  private closed = false;
  private delivered = 0;
  private failed = 0;
  private invalid = 0;
  private bytes = 0;
  private peak = 0;
  private active = 0;
  private latest = 0;
  constructor(
    private readonly signal: AbortSignal,
    private readonly now: () => number = () => performance.now(),
  ) {}
  start(request: number, index: number) {
    this.signal.throwIfAborted();
    if (this.closed || this.calls.has(request)) throw new InvalidChildResult('identity');
    const call: Call = { request, index, started: this.now(), bytes: 0, phase: 'running' };
    this.calls.set(request, call);
    this.active++;
    this.peak = Math.max(this.peak, this.active);
    const current = () => !this.closed && !this.signal.aborted && this.calls.get(request) === call;
    const receive = (input: unknown, name: string) => {
      this.signal.throwIfAborted();
      if (!current() || call.phase !== 'running') throw new InvalidChildResult('identity');
      try {
        const result = inspectChildResult(input, name);
        const key = this.reserveIdentity(result.id);
        call.id = result.id;
        call.phase = 'returned';
        call.bytes = result.bytes;
        call.error = result.isError;
        this.bytes += call.bytes;
        return { ...result, id: key };
      } catch (error) {
        call.phase = 'invalid';
        this.invalid++;
        throw error;
      }
    };
    const deliver = (isError: boolean) => {
      this.signal.throwIfAborted();
      if (!current() || (call.phase !== 'returned' && call.phase !== 'invalid'))
        throw new InvalidChildResult('identity');
      if (call.id) this.activeIds.delete(call.id);
      call.phase = 'delivered';
      call.error = isError;
      call.elapsed = Math.max(0, this.now() - call.started);
      this.latest = Math.max(this.latest, call.elapsed);
      this.delivered++;
      if (isError) this.failed++;
      this.active--;
    };
    return { current, receive, deliver };
  }
  get complete() {
    return !this.closed && !this.signal.aborted && this.delivered === this.calls.size;
  }
  close(sessionId: string, toolCallId: string) {
    if (this.closed) return;
    this.closed = true;
    if (reports.hasSubscribers)
      reports.publish({
        sessionId,
        toolCallId,
        started: this.calls.size,
        delivered: this.delivered,
        failed: this.failed,
        invalid: this.invalid,
        unfinished: this.active,
        peakParallel: this.peak,
        bytes: this.bytes,
        longestMs: Math.round(this.latest),
      });
    this.calls.clear();
    this.activeIds.clear();
    this.retainedIds.clear();
  }
}
