import { at, field, list, text, type WireObject } from './records';
import {
  identifier,
  ordinary,
  repairSequence,
  textMessage,
  type Entry,
  type Invocation,
  type Traversal,
} from './sequence';
const userTypes = new Set(['text', 'image_url', 'input_audio', 'file']);
const barrier: Entry = { type: 'barrier' };
function assistant(message: WireObject, limit: Traversal): Entry {
  const calls = list(message, 'tool_calls');
  if (!calls?.length || calls.length > 1024 || !limit.charge(calls.length)) return barrier;
  const items: Invocation[] = [];
  for (let index = 0; index < calls.length; index++) {
    const call = at(calls, index);
    if (!ordinary(call) || text(call, 'type') !== 'function') return barrier;
    const target = field(call, 'function');
    if (!ordinary(target)) return barrier;
    const name = identifier(target, 'name');
    const id = identifier(call, 'id');
    if (!name || !id || typeof field(target, 'arguments') !== 'string') return barrier;
    items.push({ name, id, kind: 'function' });
  }
  return { type: 'calls', items };
}
function decode(message: WireObject, limit: Traversal): Entry {
  if (field(message, 'function_call') !== undefined) return barrier;
  const role = text(message, 'role');
  if (role === 'assistant') return assistant(message, limit);
  if (field(message, 'tool_calls') !== undefined) return barrier;
  if (role === 'user') {
    if (field(message, 'tool_call_id') !== undefined || field(message, 'name') !== undefined)
      return barrier;
    return textMessage(message, userTypes, limit) ? { type: 'user' } : barrier;
  }
  if (role !== 'tool') return barrier;
  const id = identifier(message, 'tool_call_id');
  const name = identifier(message, 'name');
  if (!id || (!name && field(message, 'name') !== undefined)) return barrier;
  if (typeof field(message, 'content') !== 'string' && !textMessage(message, userTypes, limit))
    return barrier;
  return { type: 'result', reply: { id, name, kind: 'function' } };
}
export function repairChat(payload: unknown) {
  if (field(payload, 'previous_response_id') !== undefined) return;
  return repairSequence(payload, { decode, property: 'messages', consecutive: false });
}
