import { entries, field, index, kind, list, record, string } from './fields';
import type { NativeBlocks, Lane } from './blocks';
function typeOf(input: unknown): Lane {
  switch (kind(input)) {
    case 'text':
    case 'text_delta':
      return 'text';
    case 'thinking':
    case 'redacted_thinking':
    case 'thinking_delta':
      return 'thinking';
    case 'tool_use':
    case 'input_json_delta':
      return 'tools';
    default:
      return 'other';
  }
}
function start(input: unknown, position: number | undefined, blocks: NativeBlocks) {
  const key = blocks.key(position);
  const lane = typeOf(input);
  blocks.open(key, lane, field(input, 'id'), field(input, 'name'));
  if (lane === 'text') blocks.delta(key, lane, field(input, 'text'));
  if (lane === 'thinking') blocks.delta(key, lane, field(input, 'thinking'));
}
export function messagesFrame(event: unknown, blocks: NativeBlocks) {
  switch (kind(event)) {
    case 'message_start':
    case 'message': {
      const message = field(event, 'message') ?? event;
      for (const [i, item] of entries(list(message, 'content'))) start(item, i, blocks);
      const reason = string(message, 'stop_reason');
      if (reason) blocks.finish(reason);
      return;
    }
    case 'content_block_start':
      start(field(event, 'content_block'), index(event), blocks);
      return;
    case 'content_block_stop':
      blocks.close(blocks.key(index(event)));
      return;
    case 'content_block_delta': {
      const delta = field(event, 'delta');
      if (!record(delta)) {
        blocks.invalid();
        return;
      }
      const lane = typeOf(delta);
      const key = blocks.key(index(event));
      if (lane === 'tools') blocks.delta(key, lane, field(delta, 'partial_json'), true);
      else if (lane === 'text' || lane === 'thinking')
        blocks.delta(key, lane, field(delta, lane), true);
      else blocks.unused();
      return;
    }
    case 'message_delta': {
      const reason = string(field(event, 'delta'), 'stop_reason');
      if (reason) blocks.finish(reason);
      return;
    }
    case 'message_stop':
      if (!blocks.stopped) blocks.finish('unknown');
      return;
    case 'error':
      blocks.finish('failed');
      return;
    default:
      blocks.unused();
  }
}
