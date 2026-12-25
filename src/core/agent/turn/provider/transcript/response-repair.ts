import { at, field, list, text, type WireObject } from './records';
import {
  identifier,
  ordinary,
  repairSequence,
  textMessage,
  type Entry,
  type Traversal,
} from './sequence';
const userTypes = new Set(['input_text', 'input_image', 'input_file']);
const barrier: Entry = { type: 'barrier' };
function validOutput(value: WireObject, limit: Traversal) {
  if (typeof field(value, 'output') === 'string') return true;
  const parts = list(value, 'output');
  if (!parts || !limit.charge(parts.length)) return false;
  for (let index = 0; index < parts.length; index++) {
    const item = at(parts, index);
    if (!ordinary(item) || !userTypes.has(text(item, 'type') ?? '')) return false;
  }
  return true;
}
function decode(item: WireObject, limit: Traversal): Entry {
  const type = text(item, 'type');
  if (
    field(item, 'id') !== undefined ||
    (field(item, 'status') !== undefined && text(item, 'status') !== 'completed')
  )
    return barrier;
  if (text(item, 'role') === 'user') {
    if (type !== undefined && type !== 'message') return barrier;
    if (field(item, 'call_id') !== undefined) return barrier;
    return textMessage(item, userTypes, limit) ? { type: 'user' } : barrier;
  }
  if (field(item, 'role') !== undefined) return barrier;
  const id = identifier(item, 'call_id');
  if (!id) return barrier;
  switch (type) {
    case 'function_call':
    case 'custom_tool_call': {
      const name = identifier(item, 'name');
      const custom = type === 'custom_tool_call';
      if (!name || typeof field(item, custom ? 'input' : 'arguments') !== 'string') return barrier;
      return { type: 'calls', items: [{ id, name, kind: custom ? 'custom' : 'function' }] };
    }
    case 'function_call_output':
    case 'custom_tool_call_output': {
      if (!validOutput(item, limit)) return barrier;
      return {
        type: 'result',
        reply: { id, kind: type === 'function_call_output' ? 'function' : 'custom' },
      };
    }
    default:
      return barrier;
  }
}
export function repairResponses(payload: unknown) {
  if (
    field(payload, 'previous_response_id') !== undefined ||
    field(payload, 'conversation') !== undefined
  )
    return;
  return repairSequence(payload, { decode, property: 'input', consecutive: true });
}
