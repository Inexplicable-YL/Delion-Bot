import { hash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import type { Api, Model, Message } from '@earendil-works/pi-ai';
import { imageCeiling, isLLMMediaContentRejectionMessage } from './llm-error-classifier';
const events = channel('nisyro.agent.turn.media');
export type MediaRemoval = 'content' | 'count';
type Item = { position: number; block: number; digest: string };
type Memory = { bad: Set<string>; limit?: number };
export class RequestMediaRegistry {
  private routes = new Map<string, Memory>();
  get(model: Model<Api>) {
    const key = hash(
      'sha256',
      JSON.stringify([model.baseUrl, model.api, model.provider, model.id]),
    );
    const state = this.routes.get(key) ?? { bad: new Set<string>() };
    this.routes.delete(key);
    this.routes.set(key, state);
    if (this.routes.size > 24) this.routes.delete(this.routes.keys().next().value!);
    return state as Memory;
  }
}
export class MediaRecovery {
  private items: Item[] = [];
  private omitted = new Map<Item, MediaRemoval>();
  private state: Memory;
  private remembered: number;
  private ceiling?: number;
  private retries = 0;
  private settled = false;
  constructor(
    model: Model<Api>,
    private messages: Message[],
    registry: RequestMediaRegistry,
    private identity: { sessionId?: string; turnId?: string },
  ) {
    this.state = registry.get(model);
    messages.forEach((message, position) => {
      if (message.role !== 'user' && message.role !== 'toolResult') return;
      if (typeof message.content === 'string') return;
      message.content.forEach((part, block) => {
        if (part.type === 'image')
          this.items.push({
            position,
            block,
            digest: hash('sha256', part.mimeType + ':' + part.data),
          });
      });
    });
    for (const item of this.items)
      if (this.state.bad.has(item.digest)) this.omitted.set(item, 'content');
    if (this.state.limit !== undefined) this.limit(this.state.limit);
    this.remembered = this.omitted.size;
    if (this.remembered) this.emit('remembered');
  }
  private emit(action: string) {
    if (events.hasSubscribers)
      events.publish({
        ...this.identity,
        action,
        retries: this.retries,
        removed: this.omitted.size,
        total: this.items.length,
      });
  }
  private limit(max: number) {
    const sent = this.items.filter((i) => !this.omitted.has(i));
    if (sent.length <= max) return false;
    for (const item of sent.slice(0, sent.length - max)) this.omitted.set(item, 'count');
    return true;
  }
  project() {
    const messages = this.omitted.size
      ? this.messages.map((message, position): Message => {
          if (
            (message.role !== 'user' && message.role !== 'toolResult') ||
            typeof message.content === 'string'
          )
            return message;
          const affected = new Map<number, MediaRemoval>();
          for (const [item, reason] of this.omitted)
            if (item.position === position) affected.set(item.block, reason);
          if (!affected.size) return message;
          return {
            ...message,
            content: message.content.map((part, index) => {
              const reason = affected.get(index);
              return reason
                ? {
                    type: 'text' as const,
                    text:
                      reason === 'content'
                        ? '[Image omitted after a provider decoding error. Ask for another copy if needed.]'
                        : '[Older image omitted to respect the provider image limit.]',
                  }
                : part;
            }),
          };
        })
      : this.messages;
    return { messages, omitted: this.omitted.size, remembered: this.remembered };
  }
  retry(text = ''): MediaRemoval | undefined {
    if (this.settled || this.retries >= 3) return;
    const limit = imageCeiling(text);
    let action: MediaRemoval;
    if (limit !== undefined) {
      if (!this.limit(limit)) return;
      this.ceiling = limit;
      action = 'count';
    } else if (isLLMMediaContentRejectionMessage(text)) {
      const pending = this.items.filter((i) => !this.omitted.has(i));
      if (!pending.length) return;
      for (const item of this.retries ? pending : pending.slice(-1))
        this.omitted.set(item, 'content');
      action = 'content';
    } else return;
    this.retries++;
    this.emit(action);
    return action;
  }
  settle(success: boolean) {
    if (this.settled) return;
    this.settled = true;
    if (!this.retries) return;
    if (success) {
      if (this.ceiling !== undefined) this.state.limit = this.ceiling;
      const included = new Set(this.items.filter((i) => !this.omitted.has(i)).map((i) => i.digest));
      for (const [item, reason] of this.omitted)
        if (reason === 'content' && !included.has(item.digest)) {
          this.state.bad.add(item.digest);
          if (this.state.bad.size > 512)
            this.state.bad.delete(this.state.bad.values().next().value!);
        }
    }
    this.emit(success ? 'recovered' : 'failed');
  }
}
