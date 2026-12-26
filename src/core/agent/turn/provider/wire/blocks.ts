import { hash } from 'node:crypto';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { fragmentLength } from './fields';
export type Lane = 'tools' | 'thinking' | 'text' | 'refusal' | 'other';
export type Stop = 'natural' | 'tools' | 'limit' | 'blocked' | 'failed' | 'cancelled' | 'unknown';
interface Slot {
  kind: Lane;
  state: 'implicit' | 'open' | 'closed';
  bytes: number;
  deltas: number;
  id?: string;
  name?: string;
}
function identity(value: unknown) {
  return typeof value === 'string' && value.length > 0 && value.length <= 2048
    ? hash('sha256', value)
    : undefined;
}
function stop(value: string): Stop {
  switch (value.toLowerCase()) {
    case 'end_turn':
    case 'stop':
    case 'stop_sequence':
    case 'completed':
      return 'natural';
    case 'tool_use':
    case 'tool_calls':
    case 'function_call':
      return 'tools';
    case 'length':
    case 'max_tokens':
    case 'max_output_tokens':
    case 'incomplete':
    case 'model_context_window_exceeded':
      return 'limit';
    case 'content_filter':
    case 'refusal':
    case 'safety':
    case 'prohibited_content':
    case 'recitation':
      return 'blocked';
    case 'error':
    case 'failed':
      return 'failed';
    case 'cancelled':
    case 'canceled':
      return 'cancelled';
    default:
      return 'unknown';
  }
}
export class NativeBlocks {
  private readonly slots = new Map<string, Slot>();
  private readonly bytes: Record<Lane, number> = {
    text: 0,
    thinking: 0,
    tools: 0,
    refusal: 0,
    other: 0,
  };
  private readonly issues = {
    missingStart: 0,
    lateDelta: 0,
    duplicateStart: 0,
    duplicateStop: 0,
    unknownStop: 0,
    changedKind: 0,
    changedIdentity: 0,
    duplicateIdentity: 0,
    invalidIndex: 0,
    discarded: 0,
    malformed: 0,
  };
  private readonly ids = new Map<string, string>();

  private sequence = 0;
  private firstText?: number;
  private firstThinking?: number;
  private firstTool?: number;
  private stopReason?: Stop;
  private stoppedAt?: number;
  private terminalFrames = 0;
  private ignored = 0;
  private changes = 0;
  private eventsWithUsage = 0;
  private maxConcurrent = 0;
  private active = 0;
  private deltas = 0;
  private completedShape?: { text: number; tools: number; thinking: number };
  next() {
    this.sequence++;
    return this.sequence <= 1_000_000;
  }
  get stopped() {
    return this.stoppedAt !== undefined;
  }
  unused() {
    this.ignored++;
  }
  usage() {
    this.eventsWithUsage++;
  }
  invalid() {
    this.issues.malformed++;
  }
  key(index: number | undefined, sub = 0, area = 'block') {
    if (index === undefined) {
      this.issues.invalidIndex++;
      return;
    }
    return area + ':' + index + ':' + sub;
  }
  private obtain(key: string | undefined, kind: Lane, explicit: boolean) {
    if (!key) return;
    const prior = this.slots.get(key);
    if (prior) {
      if (prior.kind !== kind) {
        this.issues.changedKind++;
        return;
      }
      if (explicit && prior.state === 'open') this.issues.duplicateStart++;
      if (explicit && prior.state === 'implicit') prior.state = 'open';
      return prior;
    }
    if (this.slots.size >= 4096) {
      this.issues.discarded++;
      return;
    }
    const slot: Slot = { kind, state: explicit ? 'open' : 'implicit', deltas: 0, bytes: 0 };
    this.slots.set(key, slot);
    this.active++;
    this.maxConcurrent = Math.max(this.maxConcurrent, this.active);
    return slot;
  }
  open(key: string | undefined, kind: Lane, id?: unknown, name?: unknown, explicit = true) {
    const slot = this.obtain(key, kind, explicit);
    if (!slot || !key) return;
    const ref = identity(id);
    const tool = identity(name);
    if (ref) {
      if (slot.id && slot.id !== ref) this.issues.changedIdentity++;
      else if (!slot.id) {
        const previous = this.ids.get(ref);
        if (previous && previous !== key) this.issues.duplicateIdentity++;
        this.ids.set(ref, key);
        slot.id = ref;
      }
    }
    if (tool) {
      if (slot.name && slot.name !== tool) this.issues.changedIdentity++;
      else slot.name = tool;
    }
  }
  delta(key: string | undefined, kind: Lane, value: unknown, expected = false) {
    if (typeof value !== 'string') {
      if (value !== undefined && value !== null) this.invalid();
      return;
    }
    if (key && expected && !this.slots.has(key)) this.issues.missingStart++;
    const slot = this.obtain(key, kind, false);
    if (!slot) return;
    if (slot.state === 'closed' || this.stopped) {
      this.issues.lateDelta++;
      return;
    }
    const bytes = fragmentLength(value);
    if (bytes) {
      if (kind === 'text') this.firstText ??= this.sequence;
      if (kind === 'tools') this.firstTool ??= this.sequence;
      if (kind === 'thinking') this.firstThinking ??= this.sequence;
    }
    slot.bytes += bytes;
    slot.deltas++;
    this.bytes[kind] += bytes;
    this.deltas++;
  }
  close(key: string | undefined) {
    if (!key) return;
    const item = this.slots.get(key);
    if (!item) {
      this.issues.unknownStop++;
      return;
    }
    if (item.state === 'closed') {
      this.issues.duplicateStop++;
      return;
    }
    item.state = 'closed';
    this.active--;
  }
  closeGroup(index: number | undefined) {
    if (index === undefined) return;
    const prefix = 'block:' + index + ':';
    for (const key of this.slots.keys())
      if (key.startsWith(prefix) && this.slots.get(key)?.state !== 'closed') this.close(key);
  }
  finish(value: string) {
    this.terminalFrames++;
    this.stoppedAt ??= this.sequence;
    const reason = stop(value);
    if (this.stopReason && this.stopReason !== reason) this.changes++;
    this.stopReason = reason;
  }
  finalShape(shape: { text: number; tools: number; thinking: number }) {
    this.completedShape = { ...shape };
  }
  snapshot(message: AssistantMessage) {
    const observed = { text: 0, thinking: 0, tools: 0 };
    let open = 0;
    let implicit = 0;
    let empty = 0;
    let unprojected = 0;
    let renamed = 0;
    let matched = 0;
    const projected = new Map<string, string | undefined>();
    for (const part of message.content) {
      if (part.type !== 'toolCall') continue;
      const id = identity(part.id);
      if (id) projected.set(id, identity(part.name));
    }
    for (const part of this.slots.values()) {
      if (part.kind === 'tools' || part.kind === 'text' || part.kind === 'thinking')
        observed[part.kind]++;
      if (part.state === 'open') open++;
      if (part.state === 'implicit') implicit++;
      if (!part.bytes) empty++;
      if (part.kind === 'tools' && part.id) {
        if (!projected.has(part.id)) unprojected++;
        else if (part.name && part.name !== projected.get(part.id)) renamed++;
        else matched++;
      }
    }
    const complete = this.completedShape;
    const shape = { ...(complete ?? observed), finish: this.stopped };
    const expected = this.stopReason;
    const conflict =
      (expected === 'limit' && message.stopReason !== 'length') ||
      (expected === 'tools' && message.stopReason !== 'toolUse') ||
      (expected === 'failed' && message.stopReason !== 'error') ||
      (expected === 'cancelled' && message.stopReason !== 'aborted');
    return {
      shape,
      toolCountMismatch: shape.finish && shape.tools !== projected.size,
      stream: {
        observed,
        fragments: this.deltas,
        fragmentBytes: { ...this.bytes },
        open,
        implicit,
        empty,
        peakConcurrent: this.maxConcurrent,
        ignored: this.ignored,
        usageEvents: this.eventsWithUsage,
        first: { text: this.firstText, reasoning: this.firstThinking, tool: this.firstTool },
        termination: {
          reason: expected,
          ordinal: this.stoppedAt,
          frames: this.terminalFrames,
          changes: this.changes,
          conflict,
        },
        reconciliation: {
          matched,
          unprojected,
          renamed,
          projected: projected.size,
          restated: complete !== undefined,
          toolDelta: complete ? complete.tools - observed.tools : undefined,
        },
        issues: { ...this.issues },
      },
    };
  }
}
