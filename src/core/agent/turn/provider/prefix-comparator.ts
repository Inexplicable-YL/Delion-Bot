export interface ComparableCall {
  callId: string;
  providerId: string;
  modelId: string;
  apiId: string;
  captureEpoch: number;
  requestJson?: string;
}
export interface PrefixComparison {
  relation: 'FIRST' | 'IDENTICAL' | 'CHANGED' | 'APPEND_ONLY';
  epochReason?: 'route' | 'reset';
  firstDifferencePointer?: string;
}
export function compareContextPrefix(
  current: ComparableCall,
  previous?: ComparableCall,
): PrefixComparison {
  if (
    !previous?.requestJson ||
    !current.requestJson ||
    current.captureEpoch !== previous.captureEpoch
  )
    return { relation: 'FIRST', epochReason: 'reset' };
  if (
    previous.apiId !== current.apiId ||
    previous.modelId !== current.modelId ||
    previous.providerId !== current.providerId
  )
    return { relation: 'FIRST', epochReason: 'route' };
  if (current.requestJson === previous.requestJson) return { relation: 'IDENTICAL' };
  const before = JSON.parse(previous.requestJson);
  const after = JSON.parse(current.requestJson);
  let appended = false;
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[name],
      b = after[name];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (
      (name === 'messages' || name === 'input') &&
      Array.isArray(a) &&
      Array.isArray(b) &&
      b.length > a.length &&
      a.every((v, i) => JSON.stringify(v) === JSON.stringify(b[i]))
    ) {
      appended = true;
      continue;
    }
    return { relation: 'CHANGED', firstDifferencePointer: '/' + name };
  }
  return { relation: appended ? 'APPEND_ONLY' : 'IDENTICAL' };
}
