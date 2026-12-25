import { contentEvidence, evidenceKey, type ContentPart } from './evidence';
export interface Operation {
  toolName: string;
  toolCallId: string;
  parentToolCallId?: string;
  input: unknown;
}
interface Outcome extends Operation {
  content: readonly ContentPart[];
  isError: boolean;
}
export interface Sample {
  key: string;
  failed: boolean;
  denied: boolean;
  children: number;
}
export interface Round {
  samples: Sample[];
  waiting: boolean;
  incomplete: boolean;
  duplicates: number;
}
const maxCalls = 2048;
const interaction = new Set(['ask_user', 'exit_plan_mode', 'wait_agent']);
function waiting(name: string, input: unknown) {
  if (interaction.has(name)) return true;
  if (name !== 'task_output' || !input || typeof input !== 'object') return false;
  return Object.getOwnPropertyDescriptor(input, 'wait')?.value === true;
}
interface Node {
  parent?: string;
  name: string;
  action?: string;
  result?: string;
  failed: boolean;
  waiting: boolean;
  children: string[];
}
export class OperationTree {
  private readonly calls = new Map<string, Node>();
  private readonly denials = new Set<string>();
  private incomplete = false;
  private duplicates = 0;
  deny(id: string) {
    if (this.denials.size < maxCalls) this.denials.add(id);
    else this.incomplete = true;
  }
  start(event: Operation) {
    const { toolCallId: id, toolName: name, parentToolCallId: parent, input } = event;
    if (this.calls.has(id)) {
      this.incomplete = true;
      this.duplicates++;
      return;
    }
    if (this.calls.size >= maxCalls || !id) {
      this.incomplete = true;
      return;
    }
    const action = evidenceKey([name, input]);
    this.calls.set(id, {
      name,
      parent,
      action,
      failed: false,
      waiting: waiting(name, input),
      children: [],
    });
  }
  finish(event: Outcome) {
    const id = event.toolCallId;
    if (!this.calls.has(id)) this.start(event);
    const item = this.calls.get(id);
    if (!item) return;
    if (
      item.result !== undefined ||
      item.name !== event.toolName ||
      item.parent !== event.parentToolCallId
    ) {
      this.incomplete = true;
      this.duplicates++;
      return;
    }
    item.action = evidenceKey([event.toolName, event.input]);
    item.waiting = waiting(item.name, event.input);
    item.result = contentEvidence(event.content);
    item.failed = event.isError;
    if (!item.result || !item.action) this.incomplete = true;
  }
  terminal(event: Outcome) {
    const item = this.calls.get(event.toolCallId);
    if (!item?.result) {
      this.finish(event);
      return;
    }
    if (item.parent || item.name !== event.toolName) {
      this.incomplete = true;
      return;
    }
    item.failed = event.isError;
    item.result = contentEvidence(event.content);
    if (!item.result) this.incomplete = true;
  }
  private collect(id: string, seen: Set<string>, depth: number): Sample | undefined {
    const item = this.calls.get(id);
    if (!item || seen.has(id) || depth > 16 || !item.action || !item.result) return;
    seen.add(id);
    const nested: string[] = [];
    let denied = this.denials.has(id);
    let failed = item.failed;
    let children = 0;
    for (const child of item.children) {
      const branch = this.collect(child, seen, depth + 1);
      if (!branch) return;
      denied ||= branch.denied;
      failed ||= branch.failed;
      children += branch.children + 1;
      nested.push(branch.key);
    }
    const binding = item.name === 'run_code' && nested.length ? item.name : item.action;
    const key = evidenceKey([binding, nested, denied, failed, item.result]);
    if (key) return { key, failed, denied, children };
  }
  settle(): Round {
    const samples: Sample[] = [];
    let pause = false;
    const seen = new Set<string>();
    for (const [id, item] of this.calls) {
      if (item.waiting) pause = true;
      if (!item.parent) continue;
      const parent = this.calls.get(item.parent);
      if (!parent) {
        this.incomplete = true;
        continue;
      }
      parent.children.push(id);
    }
    if (!this.incomplete && !pause) {
      for (const [id, item] of this.calls) {
        if (item.parent) continue;
        const sample = this.collect(id, seen, 0);
        if (!sample) {
          this.incomplete = true;
          break;
        }
        samples.push(sample);
      }
      if (seen.size !== this.calls.size) this.incomplete = true;
    }
    const round = {
      samples: this.incomplete || pause ? [] : samples,
      waiting: pause,
      incomplete: this.incomplete,
      duplicates: this.duplicates,
    };
    this.clear();
    return round;
  }
  clear() {
    this.calls.clear();
    this.denials.clear();
    this.incomplete = false;
    this.duplicates = 0;
  }
}
