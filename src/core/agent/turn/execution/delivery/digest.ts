import { createHash } from 'node:crypto';
export type Comparison = 'equal' | 'longer' | 'shorter' | 'changed' | 'not_observed';
export interface Size {
  bytes: number;
  units: number;
}
interface Summary extends Size {
  digest: string;
}
function summarize(value: string): Summary {
  return {
    bytes: Buffer.byteLength(value),
    units: value.length,
    digest: createHash('sha256').update(value, 'utf16le').digest('hex'),
  };
}
function paired(previous: string, next: string) {
  if (!previous || !next) return false;
  const last = previous.charCodeAt(previous.length - 1);
  const first = next.charCodeAt(0);
  return last >= 0xd800 && last <= 0xdbff && first >= 0xdc00 && first <= 0xdfff;
}
export class DeltaEvidence {
  private hash?: ReturnType<typeof createHash>;
  private digest?: string;
  private tail = '';
  private bytes = 0;
  private units = 0;
  private pieces = 0;
  private joins = 0;
  private empty = 0;
  append(value: string) {
    if (!value) {
      this.empty++;
      return;
    }
    if (this.digest !== undefined) throw Error('Delivery evidence is closed');
    this.hash ??= createHash('sha256');
    if (paired(this.tail, value)) {
      this.bytes -= 2;
      this.joins++;
    }
    this.bytes += Buffer.byteLength(value);
    this.tail = value.slice(-1);
    this.hash.update(value, 'utf16le');
    this.units += value.length;
    this.pieces++;
  }
  seal() {
    if (!this.hash) return;
    this.digest = this.hash.digest('hex');
    this.hash = undefined;
    this.tail = '';
  }
  compare(value: string): Comparison {
    this.seal();
    if (!this.pieces) return 'not_observed';
    if (value.length < this.units) return 'shorter';
    if (value.length > this.units) return 'longer';
    return summarize(value).digest === this.digest ? 'equal' : 'changed';
  }
  snapshot() {
    return {
      pieces: this.pieces,
      units: this.units,
      bytes: this.bytes,
      joinedSurrogates: this.joins,
      empty: this.empty,
    };
  }
}
export class ClosedEvidence {
  private summary: Summary;
  constructor(value: string) {
    this.summary = summarize(value);
  }
  compare(value: string): Comparison {
    if (value.length !== this.summary.units)
      return value.length > this.summary.units ? 'longer' : 'shorter';
    if (Buffer.byteLength(value) !== this.summary.bytes) return 'changed';
    return summarize(value).digest === this.summary.digest ? 'equal' : 'changed';
  }
}
