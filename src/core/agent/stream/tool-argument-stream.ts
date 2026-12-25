import { isDeepStrictEqual } from 'node:util';
import type { AssistantMessage, AssistantMessageEvent, ToolCall } from '@earendil-works/pi-ai';

function exactArguments(raw: string, call: ToolCall): ToolCall['arguments'] | undefined {
  if (call.argumentsError || !/\d{16}/.test(raw)) return;
  let changed = false;
  try {
    const args = JSON.parse(raw, (_key, value: unknown, token?: { source?: string }) => {
      if (
        typeof value === 'number' &&
        !Number.isSafeInteger(value) &&
        token?.source &&
        /^-?\d+$/.test(token.source)
      ) {
        changed = true;
        return token.source;
      }
      return value;
    });
    if (changed && isDeepStrictEqual(JSON.parse(raw), call.arguments)) return args;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

export class ToolArgumentStream {
  private readonly fragments = new Map<number, string>();
  private readonly recovered = new Map<
    string,
    { original: ToolCall['arguments']; exact: ToolCall['arguments'] }
  >();

  observe(event: AssistantMessageEvent) {
    if (event.type === 'toolcall_delta') {
      const { contentIndex, delta } = event;
      this.fragments.set(contentIndex, (this.fragments.get(contentIndex) ?? '') + delta);
    } else if (event.type === 'toolcall_end') {
      this.restore(event.contentIndex, event.toolCall);
    } else if (event.type === 'done') {
      this.finish(event.message);
    }
  }

  finish(message: AssistantMessage) {
    for (const [index, part] of message.content.entries()) {
      if (part.type === 'toolCall') this.restore(index, part);
    }
  }

  applyRecovered(call: ToolCall) {
    const previous = this.recovered.get(call.id);
    if (previous && !call.argumentsError && isDeepStrictEqual(previous.original, call.arguments))
      call.arguments = structuredClone(previous.exact);
  }
  private restore(index: number, call: ToolCall) {
    const raw = this.fragments.get(index);
    if (raw !== undefined) {
      this.fragments.delete(index);
      const exact = exactArguments(raw, call);
      if (exact) {
        this.recovered.set(call.id, { original: call.arguments, exact });
        call.arguments = exact;
      }
      return;
    }
    this.applyRecovered(call);
  }
}

export function roundedIntegerPath(
  original: unknown,
  validated: unknown,
  path = 'arguments',
): string | undefined {
  if (typeof validated === 'number') {
    if (
      typeof original !== 'string' ||
      Number.isSafeInteger(validated) ||
      !/^-?\d{16,}$/.test(original)
    )
      return;
    if (!Number.isInteger(validated) || BigInt(original) !== BigInt(validated)) return path;
    return;
  }
  if (Array.isArray(validated)) {
    for (const [index, value] of validated.entries()) {
      const error = roundedIntegerPath(
        Array.isArray(original) ? original[index] : original,
        value,
        path + '[' + index + ']',
      );
      if (error) return error;
    }
  } else if (
    validated &&
    typeof validated === 'object' &&
    original &&
    typeof original === 'object'
  ) {
    for (const [key, value] of Object.entries(validated)) {
      const error = roundedIntegerPath(Reflect.get(original, key), value, path + '.' + key);
      if (error) return error;
    }
  }
}
