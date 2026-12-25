import { at, field, list, text, type Part, type ScanBudget, type Shape } from './records';
type Sink = (part: Part) => void;
function boundary(row: number, sink: Sink) {
  sink({ kind: 'boundary', row, index: -1 });
}
function messages(item: unknown, row: number, budget: ScanBudget, sink: Sink) {
  const role = text(item, 'role');
  const blocks = list(item, 'content');
  if (!blocks) {
    if (role === 'user' || role === 'assistant') boundary(row, sink);
    return;
  }
  if (!budget.acceptBlocks(blocks.length)) return;
  let effect = false;
  for (let index = 0; index < blocks.length; index++) {
    const block = at(blocks, index);
    const type = text(block, 'type');
    if (type === 'tool_use' && role === 'assistant') {
      effect = true;
      sink({ kind: 'invoke', row, index, id: text(block, 'id'), name: text(block, 'name') });
    } else if (type === 'tool_result' && role === 'user') {
      effect = true;
      sink({
        kind: 'result',
        row,
        index,
        id: text(block, 'tool_use_id'),
        failed: field(block, 'is_error') === true,
      });
    }
  }
  if (!effect && (role === 'user' || role === 'assistant')) boundary(row, sink);
}
function chat(item: unknown, row: number, budget: ScanBudget, sink: Sink) {
  const role = text(item, 'role');
  if (role === 'tool') {
    sink({
      kind: 'result',
      row,
      index: 0,
      id: text(item, 'tool_call_id'),
      name: text(item, 'name'),
    });
    return;
  }
  const calls = list(item, 'tool_calls');
  if (role !== 'assistant' || !calls?.length) {
    if (role === 'user' || role === 'assistant') boundary(row, sink);
    return;
  }
  if (!budget.acceptBlocks(calls.length)) return;
  for (let index = 0; index < calls.length; index++) {
    const call = at(calls, index);
    sink({
      kind: 'invoke',
      row,
      index,
      id: text(call, 'id'),
      name: text(field(call, 'function'), 'name'),
    });
  }
}
function responses(item: unknown, row: number, sink: Sink) {
  const type = text(item, 'type');
  switch (type) {
    case 'function_call':
    case 'custom_tool_call':
      sink({ kind: 'invoke', row, index: 0, id: text(item, 'call_id'), name: text(item, 'name') });
      return;
    case 'function_call_output':
    case 'custom_tool_call_output':
      sink({
        kind: 'result',
        row,
        index: 0,
        id: text(item, 'call_id'),
        failed: field(item, 'status') === 'failed',
      });
      return;
    case 'message':
      boundary(row, sink);
      return;
    default:
      if (text(item, 'role') === 'user') boundary(row, sink);
  }
}
function generative(item: unknown, row: number, budget: ScanBudget, sink: Sink) {
  const blocks = list(item, 'parts');
  if (!blocks || !budget.acceptBlocks(blocks.length)) return;
  let effect = false;
  for (let index = 0; index < blocks.length; index++) {
    const part = at(blocks, index);
    const call = field(part, 'functionCall');
    const result = field(part, 'functionResponse');
    if (call) {
      effect = true;
      sink({ kind: 'invoke', row, index, id: text(call, 'id'), name: text(call, 'name') });
    } else if (result) {
      effect = true;
      sink({
        kind: 'result',
        row,
        index,
        id: text(result, 'id'),
        name: text(result, 'name'),
        failed: field(field(result, 'response'), 'error') !== undefined,
      });
    }
  }
  if (!effect) boundary(row, sink);
}
export function readWire(payload: unknown, shape: Shape, budget: ScanBudget, sink: Sink) {
  const fieldName =
    shape === 'responses' ? 'input' : shape === 'generative' ? 'contents' : 'messages';
  const rows = list(payload, fieldName);
  if (shape === 'unknown' || !rows || !budget.acceptRows(rows.length)) return;
  for (let row = 0; row < rows.length; row++) {
    if (budget.report.limit) return;
    const item = at(rows, row);
    switch (shape) {
      case 'chat':
        chat(item, row, budget, sink);
        break;
      case 'messages':
        messages(item, row, budget, sink);
        break;
      case 'responses':
        if (!budget.acceptBlocks(1)) return;
        responses(item, row, sink);
        break;
      case 'generative':
        generative(item, row, budget, sink);
        break;
    }
  }
}
