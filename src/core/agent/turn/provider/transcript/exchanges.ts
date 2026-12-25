import { initial, ScanBudget, shapeOf, type Part, type Inspection } from './records';
import { readWire } from './readers';
interface Pending {
  order: number;
  name?: string;
  row: number;
}
interface Bucket {
  head: number;
  entries: Pending[];
}
export class ExchangeLedger {
  private readonly ids = new Map<string, Pending>();
  private readonly anonymous = new Map<string, Bucket>();
  private readonly observed = new Set<string>();
  private readonly resolved = new Set<string>();
  private order = 0;
  private open = 0;
  private last = -1;
  private lastRow = -1;
  private interrupted = false;
  constructor(private report: Inspection) {}
  accept(part: Part) {
    if (part.kind === 'boundary') {
      if (this.open && !this.interrupted) {
        this.report.interrupted++;
        this.interrupted = true;
      }
      return;
    }
    if (part.kind === 'invoke') this.invoke(part);
    else if (part.kind === 'result') this.result(part);
  }
  private invoke(part: Part) {
    this.report.calls++;
    const call = { order: this.order++, name: part.name, row: part.row };
    if (part.id) {
      if (this.observed.has(part.id)) this.report.duplicates++;
      this.observed.add(part.id);
      if (this.ids.has(part.id)) return;
      this.ids.set(part.id, call);
    } else if (part.name && this.report.shape === 'generative') {
      const pending = this.anonymous.get(part.name) ?? { head: 0, entries: [] };
      pending.entries.push(call);
      this.anonymous.set(part.name, pending);
    } else {
      this.report.missingIds++;
      return;
    }
    if (this.open === 1) this.report.parallel++;
    this.open++;
    this.report.peakParallel = Math.max(this.report.peakParallel, this.open);
  }
  private take(part: Part) {
    if (part.id) {
      const call = this.ids.get(part.id);
      if (!call && this.resolved.has(part.id)) this.report.duplicates++;
      this.ids.delete(part.id);
      this.resolved.add(part.id);
      return call;
    }
    if (!part.name || this.report.shape !== 'generative') {
      this.report.missingIds++;
      return;
    }
    const bucket = this.anonymous.get(part.name);
    if (!bucket) return;
    const call = bucket.entries[bucket.head++];
    if (bucket.head >= bucket.entries.length) this.anonymous.delete(part.name);
    return call;
  }
  private result(part: Part) {
    this.report.results++;
    if (part.failed) this.report.errors++;
    const call = this.take(part);
    if (!call) {
      this.report.orphans++;
      return;
    }
    if (part.name && call.name && part.name !== call.name) this.report.mismatches++;
    if (call.order < this.last && this.lastRow === call.row) this.report.reordered++;
    this.last = call.order;
    this.lastRow = call.row;
    this.open--;
    if (!this.open) this.interrupted = false;
  }
  finish() {
    this.report.unresolved = this.open;
    return this.report;
  }
}
export function inspectExchanges(payload: unknown, api: string): Inspection {
  const shape = shapeOf(payload, api);
  const report = initial(shape);
  const ledger = new ExchangeLedger(report);
  const budget = new ScanBudget(report);
  readWire(payload, shape, budget, (part) => ledger.accept(part));
  return ledger.finish();
}
