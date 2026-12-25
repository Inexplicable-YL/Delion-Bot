import { createHash } from 'node:crypto';
import type { SessionPolicy } from '../../sandbox/mode';
import { taskDefinition } from '../../permissions/task-definition';
import { pathCapability } from '../../permissions/paths';
import {
  inspectBody,
  scanCommand,
  type ShellInput,
  type CommandSurface,
  type PathEffect,
  type FileInput,
} from './command-surface';
import { ProtectedLocations, type Violation } from './paths';
import { scriptSource } from './script-source';
interface Inspection {
  fingerprint: string;
  violation?: Violation;
  review: boolean;
  mutation: boolean;
}
const maxSource = 2 * 1024 * 1024;
export class CommandEvidence implements CommandSurface {
  private readonly pending: (ShellInput | FileInput)[] = [];
  private readonly seen = new Set<string>();
  private readonly effects = new Set<string>();
  private readonly digest = createHash('sha256');
  private readonly locations: ProtectedLocations;
  private remaining = maxSource;
  private tasks = 0;
  private violation?: Violation;
  private review = false;
  private mutation = false;
  constructor(
    private readonly policy: SessionPolicy,
    roots: readonly string[],
    private readonly signal: AbortSignal,
  ) {
    this.locations = new ProtectedLocations(policy, roots);
    this.note(this.locations.scope, policy.mode, policy.sandbox, policy.writableRoots);
  }
  private note(...data: unknown[]) {
    this.digest.update(JSON.stringify(data));
  }
  private enqueue(item: ShellInput | FileInput) {
    this.signal.throwIfAborted();
    if (this.violation) return;
    const id = JSON.stringify(item);
    if (this.seen.has(id)) return;
    if (this.seen.size >= 80) {
      this.violation = 'budget';
      return;
    }
    this.seen.add(id);
    this.pending.push(item);
  }
  script(input: FileInput) {
    this.enqueue(input);
  }
  command(input: ShellInput) {
    this.enqueue(input);
  }
  target(effect: PathEffect) {
    this.signal.throwIfAborted();
    if (this.violation) return;
    const key = JSON.stringify(effect);
    if (this.effects.has(key)) return;
    if (this.effects.size >= 512) {
      this.violation = 'budget';
      return;
    }
    this.effects.add(key);
    const result = this.locations.check(effect);
    this.note(effect, result.paths);
    this.violation = result.violation;
    this.mutation = true;
    if (this.policy.mode !== 'full') {
      const capability = pathCapability(
        { path: effect.path, action: effect.action },
        { ...this.policy, cwd: effect.cwd },
      );
      if (capability.risk || effect.action === 'delete') this.review = true;
    }
  }
  task(words: string[], cwd: string) {
    if (this.violation || !this.locations.permitsSource(cwd)) return;
    const definition = taskDefinition({ ...this.policy, cwd }, words);
    if (!definition) return;
    if (++this.tasks > 32) {
      this.violation = 'budget';
      return;
    }
    if (definition === 'unresolved') {
      this.note('unresolved', words, cwd);
      return;
    }
    this.note('task', words, cwd, definition.fingerprint);
    if (definition.affectedFile) this.review = true;
    for (const source of definition.scripts)
      this.command({ source, cwd, shell: process.platform === 'win32' ? 'cmd' : 'bash' });
  }
  private async file(input: FileInput) {
    const entry = await scriptSource(input, this.locations, this.remaining, this.signal);
    this.note('file', input, entry?.location, entry?.identity);
    if (!entry) return;
    if (entry.identity === 'changed') {
      this.violation = 'ambiguous';
      return;
    }
    this.remaining -= entry.bytes;
    if (!entry.source || !entry.language) {
      if (entry.source === undefined) this.review = true;
      return;
    }
    this.note(entry.source);
    inspectBody(entry.source, entry.language, input.cwd, entry.location, this);
  }
  async inspect(command: ShellInput): Promise<Inspection> {
    this.enqueue(command);
    for (const item of this.pending) {
      this.signal.throwIfAborted();
      if (this.violation) break;
      if ('file' in item) await this.file(item);
      else {
        this.remaining -= Buffer.byteLength(item.source);
        if (this.remaining < 0) {
          this.violation = 'budget';
          break;
        }
        this.note('shell', item);
        scanCommand(item, this);
      }
    }
    this.signal.throwIfAborted();
    return {
      fingerprint: this.digest.digest('hex'),
      violation: this.violation,
      review: this.review,
      mutation: this.mutation,
    };
  }
}
