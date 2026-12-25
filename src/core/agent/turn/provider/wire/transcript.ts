import type { Api, AssistantMessage } from '@earendil-works/pi-ai';
import { NativeBlocks } from './blocks';
import { NativeUsage } from './usage';
import { chatFrame, generativeFrame } from './chat';
import { responseFrame } from './responses';
import { messagesFrame } from './messages';
import { field, record } from './fields';
export class NativeTranscript {
  private readonly blocks = new NativeBlocks();
  private readonly usage = new NativeUsage();
  constructor(private readonly api: Api) {}
  observe(event: unknown) {
    const blocks = this.blocks;
    if (!blocks.next()) return;
    try {
      if (!record(event)) {
        blocks.invalid();
        return;
      }
      switch (this.api) {
        case 'openai-completions':
          this.observeUsage(field(event, 'usage'), 'chat');
          chatFrame(event, blocks);
          return;
        case 'anthropic-messages':
          this.observeUsage(
            field(event, 'usage') ?? field(field(event, 'message'), 'usage'),
            'messages',
          );
          messagesFrame(event, blocks);
          return;
        case 'openai-responses':
        case 'openai-codex-responses':
          this.observeUsage(field(field(event, 'response') ?? event, 'usage'), 'responses');
          responseFrame(event, blocks);
          return;
        case 'google-generative-ai':
        case 'google-vertex':
          this.observeUsage(field(event, 'usageMetadata'), 'generative');
          generativeFrame(event, blocks);
          return;
        default:
          blocks.unused();
      }
    } catch {
      blocks.invalid();
    }
  }
  private observeUsage(value: unknown, format: Parameters<NativeUsage['observe']>[1]) {
    if (!record(value)) return;
    this.blocks.usage();
    this.usage.observe(value, format);
  }
  finish(message: AssistantMessage) {
    return { ...this.blocks.snapshot(message), usage: this.usage.finish(message.usage) };
  }
}
