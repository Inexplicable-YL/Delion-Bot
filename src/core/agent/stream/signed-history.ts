import { createHash } from 'node:crypto';
import type { Message, AssistantMessage } from '@earendil-works/pi-ai';
import { prefixBound, signed, unsigned, type ModelIdentity } from '../context/model-switch';

export class SignedHistory {
  private signatures = new Map<string, string>();

  prepare(model: ModelIdentity & { baseUrl: string }, messages: Message[], original: Message[]) {
    const bound = prefixBound(model) || model.api === 'google-generative-ai';
    if (!bound && !messages.some((message) => message.role === 'assistant' && signed(message)))
      return { messages };
    const hash = createHash('sha256').update(
      JSON.stringify([model.provider, model.api, model.id, model.baseUrl]),
    );
    const key = (message: AssistantMessage) =>
      createHash('sha256').update(JSON.stringify(message.content)).digest('hex');
    const digest = () => hash.copy().digest('hex');
    let changed = false;
    let projected: Message[] | undefined;
    for (const [index, message] of messages.entries()) {
      if (message.role === 'assistant' && signed(message)) {
        const expected = this.signatures.get(key(message));
        if (expected ? expected !== digest() : changed) {
          projected ??= messages.slice();
          projected[index] = unsigned(message);
        }
      }
      if (
        message !== original[index] &&
        JSON.stringify(message.content) !== JSON.stringify(original[index]?.content)
      )
        changed = true;
      hash.update(JSON.stringify(projected?.[index] ?? message));
    }
    const remember = (message: AssistantMessage) => {
      if (!signed(message)) return;
      this.signatures.set(key(message), digest());
      if (this.signatures.size > 256) this.signatures.delete(this.signatures.keys().next().value!);
    };
    return { messages: projected ?? messages, remember };
  }
}
