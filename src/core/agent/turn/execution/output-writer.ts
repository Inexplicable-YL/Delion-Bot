import { DeliveryComparison } from './delivery/reconciliation';
import type { AssistantMessage, AssistantMessageEvent } from '@earendil-works/pi-ai';
import { ToolArgumentStream } from '../../stream/tool-argument-stream';
import {
  OutputBoundary,
  OutputError,
  outputDefaults,
  type OutputPolicy,
  type OutputViolation,
} from './output';
import { checkEvent } from './output-frame';
import { OutputSnapshot } from './output-snapshot';
export class OutputWriter {
  private readonly reconciliation: DeliveryComparison;
  private readonly snapshot: OutputSnapshot;
  private readonly limits: OutputPolicy;
  private readonly gate: OutputBoundary;
  private readonly exact = new ToolArgumentStream();
  private violation?: OutputViolation;
  private frames = 0;
  private visible = 0;
  private thinking = 0;
  private arguments = 0;
  private hidden = 0;
  private terminal = false;

  constructor(options: Partial<OutputPolicy> = {}) {
    this.limits = { ...outputDefaults, ...options };
    this.gate = new OutputBoundary(this.limits);
    this.reconciliation = new DeliveryComparison(this.limits.maxBytes);
    this.snapshot = new OutputSnapshot(this.limits);
  }
  get stats() {
    return {
      ...this.snapshot.stats,
      reconciliation: this.reconciliation.snapshot(),
      frames: this.frames,
      visibleBytes: this.visible,
      thinkingBytes: this.thinking,
      argumentBytes: this.arguments,
      suppressed: this.hidden,
      terminal: this.terminal,
      violation: this.violation,
    };
  }
  private protect<T>(operation: () => T) {
    if (this.violation) throw new OutputError(this.violation);
    if (this.terminal) throw new OutputError('invalid_sequence');
    try {
      return operation();
    } catch (cause) {
      this.violation = cause instanceof OutputError ? cause.violation : 'invalid_frame';
      throw new OutputError(this.violation);
    }
  }
  private project(input: AssistantMessageEvent): AssistantMessageEvent {
    checkEvent(input, this.limits.maxBytes);
    if (input.type === 'done')
      return {
        type: 'done',
        reason: input.reason,
        message: this.snapshot.message(input.message, true),
      };
    if (input.type === 'error')
      return {
        type: 'error',
        reason: input.reason,
        error: this.snapshot.message(input.error, true),
      };
    const partial = this.snapshot.message(input.partial, false);
    if (input.type === 'start') return { type: 'start', partial };
    const { contentIndex } = input;
    const common = { partial, contentIndex };

    switch (input.type) {
      case 'text_start':
      case 'thinking_start':
      case 'toolcall_start':
        return { ...common, type: input.type };
      case 'text_delta':
      case 'thinking_delta':
      case 'toolcall_delta':
        return { ...common, type: input.type, delta: input.delta };
      case 'text_end':
      case 'thinking_end':
        return { ...common, type: input.type, content: input.content };
      case 'toolcall_end': {
        const { value: toolCall } = this.snapshot.call(input.toolCall, true);
        const current = partial.content[contentIndex];
        if (
          current?.type === 'toolCall' &&
          ((current.id && current.id !== toolCall.id) ||
            (current.name && current.name !== toolCall.name))
        )
          throw new OutputError('changed_identity');
        this.snapshot.closeCall(contentIndex, toolCall);
        return { ...common, type: input.type, toolCall };
      }
    }
  }
  accept(input: AssistantMessageEvent) {
    return this.protect(() => {
      const event = this.project(input);
      if ('partial' in event) this.gate.checkPartial(event);
      this.exact.observe(event);
      this.gate.accept(event);
      this.reconciliation.observe(
        event,
        'contentIndex' in event && this.snapshot.hidden(event.contentIndex),
      );
      this.frames++;
      if (event.type === 'done' || event.type === 'error') {
        this.terminal = true;
        return event;
      }
      if (event.type === 'thinking_delta' || event.type === 'thinking_end') {
        if (this.snapshot.hidden(event.contentIndex)) {
          this.hidden++;
          if (event.type === 'thinking_delta') event.delta = '';
          else event.content = '';
        }
      }
      if (event.type === 'text_delta') this.visible += Buffer.byteLength(event.delta);
      if (event.type === 'thinking_delta') this.thinking += Buffer.byteLength(event.delta);
      if (event.type === 'toolcall_delta') this.arguments += Buffer.byteLength(event.delta);
      if (
        input.type === 'toolcall_end' &&
        event.type === 'toolcall_end' &&
        Object.getOwnPropertyDescriptor(input.toolCall, 'arguments')?.writable
      )
        this.exact.applyRecovered(input.toolCall);
      return event;
    });
  }
  finish(input: AssistantMessage) {
    return this.protect(() => {
      const message = this.snapshot.message(input, true);
      this.exact.finish(message);
      this.gate.finish(message);
      this.reconciliation.finish(message, 'result');
      this.terminal = true;
      return message;
    });
  }
}
