import { channel } from 'node:diagnostics_channel';
import type {
  ToolResultEvent,
  ToolResultEventResult,
  ToolCallEventResult,
} from '@earendil-works/pi-coding-agent';
import type { ToolCall } from '../admission';
import { ResultOwnership, type Rejection } from './ownership';
import { waitFor } from '../../provider/source';
const observations = channel('nisyro.agent.turn.result');
interface Options {
  revision: (name: string) => AbortSignal;
  after?: (id: string) => Promise<void>;
  project?: (
    result: ToolResultEvent,
    signal: AbortSignal,
  ) => Promise<ToolResultEventResult | undefined>;
  retire: (id: string) => void;
  abandon?: (id: string) => void;
  read: (file: string) => void;
  invalidate: () => void;
  session?: string;
  turn?: () => string | undefined;
}
type Outcome = Rejection | 'accepted' | 'failed' | 'blocked' | 'aborted' | 'projection_error';
export class ResultDelivery {
  private readonly owners = new ResultOwnership();
  private generation = 0;
  constructor(private readonly options: Options) {}
  reset() {
    this.generation++;
    this.owners.reset();
  }
  async review(call: ToolCall, check: () => Promise<ToolCallEventResult | undefined>) {
    const receipt = this.owners.begin(call, this.options.revision(call.toolName));
    if (!receipt) return { block: true, reason: 'Invalid, duplicate or inactive tool request.' };
    try {
      const verdict = await check();
      if (!receipt.current()) {
        receipt.abandon();
        return { block: true, reason: 'The tool request is no longer active.' };
      }
      if (verdict?.block && this.options.abandon) {
        this.options.abandon(call.toolCallId);
        receipt.abandon();
      } else receipt.complete(verdict?.block === true);
      return verdict;
    } catch (cause) {
      if (receipt.current()) this.options.abandon?.(call.toolCallId);
      receipt.abandon();
      throw cause;
    }
  }
  executed(id: string, args: unknown) {
    this.owners.executed(id, args);
  }
  async accept(event: ToolResultEvent) {
    const { toolCallId: id, toolName: name, input, isError } = event;
    const start = performance.now();
    const generation = this.generation;
    const turnId = this.options.turn?.();
    const receipt = this.owners.receive(event, isError);
    const report = (outcome: Outcome) => {
      if (observations.hasSubscribers)
        observations.publish({
          sessionId: this.options.session,
          turnId,
          generation,
          outcome,
          nested: !!event.parentToolCallId,
          elapsedMs: Math.round(performance.now() - start),
        });
    };
    if (!receipt.ok) {
      report(receipt.reason);
      return;
    }
    let outcome: Outcome = 'projection_error';
    try {
      this.options.retire(id);
      if (!receipt.current()) {
        outcome = 'aborted';
        return;
      }
      if (this.options.after) await waitFor(this.options.after(id), receipt.signal);
      if (!receipt.current()) {
        outcome = 'aborted';
        return;
      }
      if (!isError && !receipt.blocked && name === 'save_run_code_script')
        this.options.invalidate();
      const patch = this.options.project
        ? await waitFor(this.options.project(event, receipt.signal), receipt.signal)
        : undefined;
      if (!receipt.current()) {
        outcome = 'aborted';
        return;
      }
      if (!isError && !receipt.blocked) {
        if (name === 'read' && !input.inspect && typeof input.path === 'string')
          this.options.read(input.path);
      }
      outcome = receipt.blocked ? 'blocked' : isError ? 'failed' : 'accepted';
      return patch;
    } catch (cause) {
      if (!receipt.current()) {
        outcome = 'aborted';
        return;
      }
      throw cause;
    } finally {
      receipt.release();
      report(outcome);
    }
  }
}
