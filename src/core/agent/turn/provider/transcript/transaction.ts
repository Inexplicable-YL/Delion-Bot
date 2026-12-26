import { repairChat } from './chat-repair';
import { repairResponses } from './response-repair';
import { channel } from 'node:diagnostics_channel';
import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { inspectExchanges } from './exchanges';
import { repairMessages } from './messages';
import { shapeOf } from './records';
const observations = channel('nisyro.agent.request.exchanges');
export function prepareTranscript(api: string, payload: unknown) {
  const shape = shapeOf(payload, api);
  const repair =
    shape === 'messages'
      ? repairMessages(payload)
      : shape === 'chat'
        ? repairChat(payload)
        : shape === 'responses' && (api === 'openai-responses' || api === 'openai-codex-responses')
          ? repairResponses(payload)
          : undefined;
  const actual = repair?.payload ?? payload;
  if (observations.hasSubscribers) {
    const report = inspectExchanges(actual, api);
    observations.publish({ ...report, repairedRows: repair?.rows ?? 0 });
  }
  return repair?.payload;
}
export function wireStamp(payload: unknown) {
  const hash = createHash('sha256');
  let nodes = 0;
  let bytes = 0;
  const visiting = new Set<object>();
  function write(value: string) {
    bytes += Buffer.byteLength(value);
    if (bytes > 96 * 1024 * 1024) return false;
    hash.update(String(value.length) + ':');
    hash.update(value);
    return true;
  }
  function append(value: unknown, depth: number): boolean {
    if (++nodes > 250000 || depth > 96) return false;
    if (typeof value === 'string')
      return value.length <= 96 * 1024 * 1024 && write('s') && write(value);
    if (value === null) return write('null');
    if (value === undefined) return write('undefined');
    if (typeof value === 'boolean' || typeof value === 'number') return write(String(value));
    if (typeof value !== 'object' || types.isProxy(value) || visiting.has(value)) return false;
    const array = Array.isArray(value);
    const prototype = Object.getPrototypeOf(value);
    if (
      array ? prototype !== Array.prototype : prototype !== null && prototype !== Object.prototype
    )
      return false;
    const keys = Object.keys(value);
    if (keys.length > 250000 - nodes || (array && keys.length !== value.length)) return false;
    if (!write(array ? '[' : '{')) return false;
    visiting.add(value);
    for (const key of keys) {
      const entry = Object.getOwnPropertyDescriptor(value, key);
      if (!entry || !('value' in entry) || !write(key) || !append(entry.value, depth + 1))
        return false;
    }
    visiting.delete(value);
    return write(array ? ']' : '}');
  }
  if (append(payload, 0)) return hash.digest('hex');
}
