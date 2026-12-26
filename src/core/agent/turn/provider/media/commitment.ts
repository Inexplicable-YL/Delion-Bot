import type { AssistantMessageEvent } from '@earendil-works/pi-ai';
import { at, field, list, text } from '../transcript/records';
type Commitment = 'text' | 'reasoning' | 'call' | 'media' | 'partial' | 'delivered';
function chat(value: unknown): Commitment | undefined {
  const choices = list(value, 'choices');
  if (!choices) return;
  for (let index = 0; index < Math.min(choices.length, 32); index++) {
    const choice = at(choices, index);
    const delta = field(choice, 'delta') ?? field(choice, 'message');
    if (list(delta, 'tool_calls')?.length || field(delta, 'function_call')) return 'call';
    if (field(delta, 'reasoning_content') || field(delta, 'reasoning')) return 'reasoning';
    if (field(delta, 'audio') || list(delta, 'images')?.length) return 'media';
    const content = field(delta, 'content');
    if (typeof content === 'string' && content.length) return 'text';
    if (list(delta, 'content')?.length) return 'partial';
  }
}
function messages(value: unknown): Commitment | undefined {
  const type = text(value, 'type');
  if (type === 'message_start') {
    if (list(field(value, 'message'), 'content')?.length) return 'partial';
    return;
  }
  if (type !== 'content_block_start' && type !== 'content_block_delta') return;
  const block = field(value, type === 'content_block_start' ? 'content_block' : 'delta');
  switch (text(block, 'type')) {
    case 'server_tool_use':
    case 'tool_use':
    case 'input_json_delta':
      return 'call';
    case 'thinking':
    case 'thinking_delta':
    case 'signature_delta':
    case 'redacted_thinking':
      return 'reasoning';
    case 'text':
    case 'text_delta':
      return 'text';
    case 'image':
    case 'document':
      return 'media';
    default:
      return 'partial';
  }
}
function responses(value: unknown): Commitment | undefined {
  const type = text(value, 'type');
  if (!type?.startsWith('response.')) return;
  if (type.startsWith('response.output_text.') || type.startsWith('response.refusal.'))
    return 'text';
  if (type.startsWith('response.reasoning')) return 'reasoning';
  if (type.startsWith('response.function_call') || type.startsWith('response.custom_tool_call'))
    return 'call';
  if (type.startsWith('response.audio.') || type.startsWith('response.image_generation_call.'))
    return 'media';
  if (type.startsWith('response.content_part.')) return 'partial';
  if (type.startsWith('response.output_item.')) {
    const item = field(value, 'item');
    switch (text(item, 'type')) {
      case 'function_call':
      case 'custom_tool_call':
        return 'call';
      case 'reasoning':
        return 'reasoning';
      default:
        return 'partial';
    }
  }
  if (list(field(value, 'response'), 'output')?.length) return 'partial';
}
function generative(value: unknown): Commitment | undefined {
  const candidates = list(value, 'candidates');
  if (!candidates) return;
  for (let i = 0; i < Math.min(candidates.length, 32); i++) {
    const content = field(at(candidates, i), 'content');
    const parts = list(content, 'parts');
    if (!parts) continue;
    for (let j = 0; j < Math.min(parts.length, 128); j++) {
      const part = at(parts, j);
      if (field(part, 'functionCall') || field(part, 'executableCode')) return 'call';
      if (field(part, 'inlineData') || field(part, 'fileData')) return 'media';
      if (field(part, 'thought')) return 'reasoning';
      if (field(part, 'text')) return 'text';
    }
  }
}
export class OutputCommitment {
  private observed?: Commitment;
  private normalized?: Commitment;
  constructor(private api: string) {}
  wire(value: unknown) {
    if (this.observed) return;
    switch (this.api) {
      case 'openai-completions':
      case 'azure-openai-completions':
        this.observed = chat(value);
        return;
      case 'openai-responses':
      case 'openai-codex-responses':
        this.observed = responses(value);
        return;
      case 'anthropic-messages':
        this.observed = messages(value);
        return;
      case 'google-generative-ai':
      case 'google-vertex':
        this.observed = generative(value);
        return;
    }
  }
  accept(event: AssistantMessageEvent) {
    if (this.normalized) return;
    if (event.type === 'error') {
      if (event.error.content.length) this.normalized = 'partial';
      return;
    }
    if (event.type === 'start') {
      if (event.partial.content.length) this.normalized = 'partial';
      return;
    }
    this.normalized = 'delivered';
  }
  get committed() {
    return !!(this.normalized || this.observed);
  }
  snapshot() {
    return { native: this.observed, normalized: this.normalized };
  }
}
