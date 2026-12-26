import type { Usage } from '@earendil-works/pi-ai';
import { count, field, record } from './fields';
type Meter = 'input' | 'output' | 'reasoning' | 'cacheRead' | 'cacheWrite' | 'total';
type Reading = Partial<Record<Meter, number>>;
export class NativeUsage {
  private readonly last: Reading = {};
  private observations = 0;
  private separateCache = false;
  private decreases = 0;
  private malformed = 0;
  private read(source: unknown, key: string, name: Meter) {
    const raw = field(source, key);
    if (raw === undefined || raw === null) return;
    const next = count(source, key);
    if (next === undefined) {
      this.malformed++;
      return;
    }
    const old = this.last[name];
    if (old !== undefined && next < old) this.decreases++;
    this.last[name] = next;
  }
  observe(input: unknown, format: 'messages' | 'responses' | 'chat' | 'generative') {
    if (!record(input)) return;
    this.observations++;
    this.separateCache = format === 'messages';
    if (format === 'generative') {
      this.read(input, 'promptTokenCount', 'input');
      this.read(input, 'candidatesTokenCount', 'output');
      this.read(input, 'thoughtsTokenCount', 'reasoning');
      this.read(input, 'cachedContentTokenCount', 'cacheRead');
      this.read(input, 'totalTokenCount', 'total');
      return;
    }
    if (format === 'messages') {
      this.read(input, 'input_tokens', 'input');
      this.read(input, 'output_tokens', 'output');
      this.read(input, 'cache_read_input_tokens', 'cacheRead');
      this.read(input, 'cache_creation_input_tokens', 'cacheWrite');
      return;
    }
    const incoming = format === 'chat' ? 'prompt_tokens' : 'input_tokens';
    const outgoing = format === 'chat' ? 'completion_tokens' : 'output_tokens';
    this.read(input, incoming, 'input');
    this.read(input, outgoing, 'output');
    this.read(input, 'total_tokens', 'total');
    this.read(field(input, incoming + '_details'), 'cached_tokens', 'cacheRead');
    this.read(field(input, outgoing + '_details'), 'reasoning_tokens', 'reasoning');
  }
  finish(normalized: Usage) {
    if (!this.observations) return;
    const { input, output, cacheRead, cacheWrite, total, reasoning } = this.last;
    const derived =
      input !== undefined && output !== undefined
        ? input + output + (this.separateCache ? (cacheRead ?? 0) + (cacheWrite ?? 0) : 0)
        : undefined;
    const native = total ?? derived;
    const difference =
      typeof normalized?.totalTokens === 'number' && native !== undefined
        ? native - normalized.totalTokens
        : undefined;
    return {
      samples: this.observations,
      malformed: this.malformed,
      decreases: this.decreases,
      counts: { ...this.last },
      totalDelta: difference,
      reasoningDelta:
        reasoning === undefined || normalized?.reasoning === undefined
          ? undefined
          : reasoning - normalized.reasoning,
    };
  }
}
