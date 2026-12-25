import { channel } from 'node:diagnostics_channel';
import { OperationTree } from './operations';
import { RoundHistory } from './rounds';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
const progress = channel('nisyro.agent.turn.progress');
const repeat = channel('nisyro.agent.turn.progress.signal');
export class TurnProgress {
  private readonly operations = new OperationTree();
  private history = new RoundHistory();
  private pending?: string;
  constructor(
    private sessionId?: string,
    private turnId?: () => string | undefined,
  ) {}
  deny(id: string) {
    this.operations.deny(id);
  }
  take() {
    const hint = this.pending;
    this.pending = undefined;
    return hint;
  }
  private clear() {
    this.history = new RoundHistory();
    this.pending = undefined;
    this.operations.clear();
  }
  bind(api: ExtensionAPI) {
    api.on('agent_start', () => this.clear());
    api.on('tool_call', (event) => {
      this.operations.start(event);
    });
    api.on('tool_result', (event) => {
      this.operations.finish(event);
    });
    api.on('turn_end', ({ message, toolResults }) => {
      if (message.role === 'assistant') {
        const requests = new Map(
          message.content.flatMap((part) =>
            part.type === 'toolCall' ? [[part.id, part.arguments] as const] : [],
          ),
        );
        for (const item of toolResults)
          this.operations.terminal({
            toolCallId: item.toolCallId,
            toolName: item.toolName,
            input: requests.get(item.toolCallId),
            content: item.content,
            isError: item.isError,
          });
      }
      const signal = this.history.observe(this.operations.settle());
      this.pending = undefined;
      if (signal) {
        this.pending = signal.denied
          ? 'The same action was denied repeatedly. Respect the decision and choose a permitted alternative.'
          : signal.failed
            ? 'Recent tool attempts failed in the same way. Check the inputs or explain what is blocking progress.'
            : 'Recent tool calls have repeated without new evidence. Use the results already available or change the approach.';
        if (repeat.hasSubscribers)
          repeat.publish({ sessionId: this.sessionId, turnId: this.turnId?.(), ...signal });
      }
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
