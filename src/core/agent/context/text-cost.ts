import { hostPorts } from '../../ports';
import { countTokens } from './token-estimator';

export { extraTokenUnits } from './token-estimator';

export function textTokens(text: string, modelId?: string) {
  return countTokens(hostPorts().tokenizer.counter(modelId), text);
}

export function projectionCost(text: string, modelId?: string) {
  const counter = hostPorts().tokenizer.counter(modelId);
  const bytes = Buffer.byteLength(text);
  return counter
    ? Math.max(Math.ceil(bytes / 12), countTokens(counter, text))
    : Math.ceil(bytes / 4);
}

export function fitTokenExcerpt<T>(
  limit: number,
  render: (bytes: number) => T,
  cost: (value: T) => number,
) {
  let bytes = Math.max(0, limit * 4);
  for (let pass = 0; pass < 3; pass++) {
    const excerpt = render(bytes);
    const used = cost(excerpt);
    if (used <= limit) return excerpt;
    bytes = Math.floor((bytes * limit) / used);
  }
  return render(Math.max(0, limit));
}
