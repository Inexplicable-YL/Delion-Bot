import { entries, field, index, kind, list, record, string } from './fields';
import type { NativeBlocks, Lane } from './blocks';
function lane(type: string | undefined): Lane {
  switch (type) {
    case 'output_text':
    case 'response.output_text.delta':
      return 'text';
    case 'reasoning':
    case 'summary_text':
    case 'response.reasoning_summary_text.delta':
    case 'response.reasoning_text.delta':
      return 'thinking';
    case 'function_call':
    case 'custom_tool_call':
    case 'response.function_call_arguments.delta':
    case 'response.custom_tool_call_input.delta':
      return 'tools';
    case 'refusal':
    case 'response.refusal.delta':
      return 'refusal';
    default:
      return 'other';
  }
}
function final(response: unknown, blocks: NativeBlocks) {
  const items = list(response, 'output');
  if (!items) return;
  const shape = { text: 0, tools: 0, thinking: 0 };
  for (const [position, item] of entries(items)) {
    const type = kind(item);
    const category = lane(type);
    if (category === 'tools') {
      shape.tools++;
      blocks.open(
        blocks.key(position),
        'tools',
        field(item, 'call_id'),
        field(item, 'name'),
        false,
      );
      blocks.closeGroup(position);
    } else if (category === 'thinking') shape.thinking++;
    else if (type === 'message')
      for (const [, part] of entries(list(item, 'content')))
        if (lane(kind(part)) === 'text') shape.text++;
  }
  blocks.finalShape(shape);
}
export function responseFrame(event: unknown, blocks: NativeBlocks) {
  const type = kind(event);
  const response = field(event, 'response') ?? event;
  const output = index(event, 'output_index');
  const sub = index(event, 'content_index') ?? index(event, 'summary_index') ?? 0;
  switch (type) {
    case 'response.output_item.added': {
      const item = field(event, 'item');
      if (!record(item)) {
        blocks.invalid();
        return;
      }
      if (kind(item) === 'message') return;
      blocks.open(
        blocks.key(output),
        lane(kind(item)),
        field(item, 'call_id'),
        field(item, 'name'),
      );
      return;
    }
    case 'response.output_item.done':
      blocks.closeGroup(output);
      return;
    case 'response.content_part.added':
    case 'response.reasoning_summary_part.added': {
      const category = lane(kind(field(event, 'part')));
      blocks.open(blocks.key(output, sub), category, undefined, undefined, category !== 'thinking');
      return;
    }
    case 'response.content_part.done':
    case 'response.reasoning_summary_part.done':
      blocks.close(blocks.key(output, sub));
      return;
    case 'response.output_text.delta':
    case 'response.function_call_arguments.delta':
    case 'response.reasoning_summary_text.delta':
    case 'response.reasoning_text.delta':
    case 'response.refusal.delta':
    case 'response.custom_tool_call_input.delta':
      blocks.delta(blocks.key(output, sub), lane(type), field(event, 'delta'), true);
      return;
    case 'response.failed':
    case 'error':
      blocks.finish('failed');
      return;
    case 'response.cancelled':
      blocks.finish('cancelled');
      return;
    case 'response.completed':
    case 'response.incomplete': {
      final(response, blocks);
      const reason =
        string(field(response, 'incomplete_details'), 'reason') ?? string(response, 'status');
      blocks.finish(reason ?? (type === 'response.completed' ? 'completed' : 'incomplete'));
      return;
    }
    default: {
      const status = string(response, 'status');
      if (status === 'completed' || status === 'incomplete') {
        final(response, blocks);
        blocks.finish(status);
      } else blocks.unused();
    }
  }
}
