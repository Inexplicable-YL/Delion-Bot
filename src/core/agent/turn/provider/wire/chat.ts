import { entries, field, index, list, record, string } from './fields';
import type { NativeBlocks } from './blocks';
export function chatFrame(event: unknown, blocks: NativeBlocks) {
  const choices = list(event, 'choices');
  if (!choices?.length) {
    if (!field(event, 'usage')) blocks.unused();
    return;
  }
  for (const [position, choice] of entries(choices, 128)) {
    if (!record(choice)) {
      blocks.invalid();
      continue;
    }
    if ((index(choice) ?? position) !== 0) {
      blocks.unused();
      continue;
    }
    const finish = string(choice, 'finish_reason');
    const message = field(choice, 'message');
    const delta = field(choice, 'delta') ?? message;
    if (record(delta)) {
      const content = field(delta, 'content');
      if (typeof content === 'string') blocks.delta('chat:text', 'text', content);
      else if (Array.isArray(content))
        for (const [i, part] of entries(list(delta, 'content')))
          blocks.delta('chat:text:' + i, 'text', field(part, 'text'));
      blocks.delta(
        'chat:thinking',
        'thinking',
        field(delta, 'reasoning_content') ?? field(delta, 'reasoning'),
      );
      blocks.delta('chat:refusal', 'refusal', field(delta, 'refusal'));
      const tools = list(delta, 'tool_calls');
      for (const [offset, call] of entries(tools)) {
        const location = index(call) ?? (field(call, 'index') === undefined ? offset : undefined);
        const key = blocks.key(location, 0, 'tool');
        const fn = field(call, 'function');
        blocks.open(key, 'tools', field(call, 'id'), field(fn, 'name'), false);
        blocks.delta(key, 'tools', field(fn, 'arguments'));
      }
      const legacy = field(delta, 'function_call');
      if (record(legacy)) {
        blocks.open('legacy', 'tools', undefined, field(legacy, 'name'), false);
        blocks.delta('legacy', 'tools', field(legacy, 'arguments'));
      }
      if (message)
        blocks.finalShape({
          text: typeof content === 'string' ? 1 : Array.isArray(content) ? content.length : 0,
          tools: tools?.length ?? (legacy ? 1 : 0),
          thinking:
            typeof (field(delta, 'reasoning_content') ?? field(delta, 'reasoning')) === 'string'
              ? 1
              : 0,
        });
    } else if (!finish) blocks.invalid();
    if (finish) blocks.finish(finish);
  }
}
export function generativeFrame(event: unknown, blocks: NativeBlocks) {
  const candidates = list(event, 'candidates');
  if (!candidates?.length) {
    if (field(event, 'promptFeedback')) blocks.finish('safety');
    else blocks.unused();
    return;
  }
  for (const [i, item] of entries(candidates, 64)) {
    if ((index(item) ?? i) !== 0) continue;
    const parts = list(field(item, 'content'), 'parts');
    for (const [ordinal, part] of entries(parts)) {
      const call = field(part, 'functionCall');
      if (record(call)) {
        const key = 'call:' + ordinal;
        blocks.open(key, 'tools', field(call, 'id'), field(call, 'name'), false);
      } else if (field(part, 'thought') === true)
        blocks.delta('reasoning:' + ordinal, 'thinking', field(part, 'text'));
      else blocks.delta('text:' + ordinal, 'text', field(part, 'text'));
    }
    const stop = string(item, 'finishReason');
    if (stop) blocks.finish(stop);
  }
}
