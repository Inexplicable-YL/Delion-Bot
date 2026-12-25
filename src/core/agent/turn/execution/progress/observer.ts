import { channel } from 'node:diagnostics_channel';
import { hash } from 'node:crypto';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
const progress = channel('nisyro.agent.turn.progress');
const repeat = channel('nisyro.agent.turn.progress.signal');
const interactive = new Set(['ask_user', 'exit_plan_mode', 'wait_agent']);
interface Frame {
  key: string;
  failed: boolean;
  denied: boolean;
}
class History {
  private samples: Frame[] = [];
  private previous?: string;
  private count = 0;
  private warnings = 0;
  private denied = 0;
  private errors = 0;
  record(frame: Frame) {
    this.count++;
    if (frame.denied) this.denied++;
    if (frame.failed) this.errors++;
    this.samples.push(frame);
    if (this.samples.length > 24) this.samples.shift();
    for (let period = 1; period <= Math.min(6, Math.floor(this.samples.length / 3)); period++) {
      const tail = this.samples.slice(-period * 3);
      if (!tail.every((value, index) => value.key === tail[index % period]?.key)) continue;
      const key = tail
        .slice(0, period)
        .map((v) => v.key)
        .sort()
        .join(':');
      if (key === this.previous) return;
      this.previous = key;
      this.warnings++;
      return { period, denied: tail.some((f) => f.denied), failed: tail.some((f) => f.failed) };
    }
    this.previous = undefined;
  }
  summary() {
    return { calls: this.count, warnings: this.warnings, denied: this.denied, errors: this.errors };
  }
}
export class TurnProgress {
  private denied = new Set<string>();
  private history = new History();
  private pending?: string;
  private children = new Map<string, string[]>();
  constructor(
    private sessionId?: string,
    private turnId?: () => string | undefined,
  ) {}
  deny(id: string) {
    this.denied.add(id);
  }
  take() {
    const hint = this.pending;
    this.pending = undefined;
    return hint;
  }
  private clear() {
    this.history = new History();
    this.pending = undefined;
    this.denied.clear();
    this.children.clear();
  }
  bind(api: ExtensionAPI) {
    api.on('agent_start', () => this.clear());
    api.on('tool_result', (event) => {
      if (!event.parentToolCallId) return;
      const id = event.parentToolCallId;
      const list = this.children.get(id) ?? [];
      if (list.length < 128)
        list.push(hash('sha256', JSON.stringify([event.toolName, event.input, event.isError])));
      this.children.set(id, list);
    });
    api.on('turn_end', ({ message, toolResults }) => {
      if (message.role !== 'assistant') return;
      const requests = new Map(
        message.content.flatMap((part) =>
          part.type === 'toolCall' ? [[part.id, part.arguments] as const] : [],
        ),
      );
      for (const item of toolResults) {
        const id = item.toolCallId;
        const name = item.toolName;
        if (interactive.has(name)) continue;
        const nested = this.children.get(id);
        const evidence = item.content.map((v) =>
          v.type === 'text' ? hash('sha256', v.text) : v.type,
        );
        const denied = this.denied.has(id);
        const key = hash(
          'sha256',
          JSON.stringify([name, nested ?? requests.get(id), denied, item.isError, evidence]),
        );
        const signal = this.history.record({ key, failed: item.isError, denied });
        if (!signal) continue;
        this.pending = signal.denied
          ? 'The same action was denied repeatedly. Respect the decision and choose a permitted alternative.'
          : signal.failed
            ? 'Recent tool attempts failed in the same way. Check the inputs or explain what is blocking progress.'
            : 'Recent tool calls have repeated without new evidence. Use the results already available or change the approach.';
        if (repeat.hasSubscribers)
          repeat.publish({ sessionId: this.sessionId, turnId: this.turnId?.(), ...signal });
      }
      this.children.clear();
      this.denied.clear();
    });
    api.on('agent_end', () => {
      if (progress.hasSubscribers)
        progress.publish({
          sessionId: this.sessionId,
          turnId: this.turnId?.(),
          ...this.history.summary(),
        });
      this.clear();
    });
  }
}
