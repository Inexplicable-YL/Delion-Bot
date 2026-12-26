import { channel } from 'node:diagnostics_channel';
import { fingerprint } from './identity';
interface Declaration {
  name: string;
  description: string;
  parameters: unknown;
}
interface Assembly {
  model: string;
  prompt: string;
  program: string;
  tools: readonly Declaration[];
  bindings: readonly Declaration[];
  mode: string;
  epoch: number;
  attempts?: number;
  updates?: {
    toolsChanged: boolean;
    permissionChanged: boolean;
    scriptsChanged: boolean;
    collaborationChanged: boolean;
    projectChanged: boolean;
  };
}
const assemblies = channel('nisyro.agent.turn.assembly');
const changes = channel('nisyro.agent.turn.prefix');
export class AssemblyObservation {
  private prior?: {
    model: string;
    prompt: string;
    tools: string;
    bindings: string;
    program: string;
  };
  constructor(
    private sessionId: string,
    private turnId: () => string | undefined,
  ) {}
  reset() {
    this.prior = undefined;
  }
  record(input: Assembly) {
    if (!assemblies.hasSubscribers && !changes.hasSubscribers) return;
    const id = {
      sessionId: this.sessionId,
      turnId: this.turnId(),
      model: input.model,
      epoch: input.epoch,
      mode: input.mode,
    };
    const describe = (tools: readonly Declaration[]) =>
      fingerprint(
        tools.map((t) => [t.name, fingerprint(t.description), fingerprint(t.parameters)]),
      );
    try {
      const current = {
        model: input.model,
        prompt: fingerprint(input.prompt),
        tools: describe(input.tools),
        bindings: describe(input.bindings),
        program: fingerprint(input.program),
      };
      const prior = this.prior;
      this.prior = current;
      const changed = prior
        ? Object.keys(current).filter((k) => Reflect.get(prior, k) !== Reflect.get(current, k))
        : [];
      if (changed.length) changes.publish({ ...id, changed });
      assemblies.publish({
        ...id,
        preparationAttempts: input.attempts,
        updates: input.updates,
        declared: input.tools.length,
        executable: input.bindings.length,
        fingerprint: current,
        changed,
      });
    } catch {
      this.reset();
    }
  }
}
