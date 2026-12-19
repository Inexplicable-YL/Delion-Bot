import { extraTokenUnits } from '../agent/context/text-cost';

export function estimateTokens(text: string) {
  return Math.ceil((text.length + extraTokenUnits(text)) / 4);
}
