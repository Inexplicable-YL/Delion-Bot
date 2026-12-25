import { evidenceKey } from './evidence';
import type { Round } from './operations';
const repetitions = 3;
const longest = 6;
interface Frame {
  key: string;
  failed: boolean;
  denied: boolean;
}
export interface ProgressSignal {
  period: number;
  failed: boolean;
  denied: boolean;
}
export class RoundHistory {
  private readonly frames: Frame[] = [];
  private warned?: string;
  private calls = 0;
  private errors = 0;
  private denials = 0;
  private warnings = 0;
  private rounds = 0;
  private waits = 0;
  private incomplete = 0;
  private nested = 0;
  private duplicates = 0;
  private barrier() {
    this.frames.length = 0;
    this.warned = undefined;
  }
  private cycle(): ProgressSignal | undefined {
    const window = this.frames;
    for (let size = 1; size <= Math.min(longest, Math.floor(window.length / repetitions)); size++) {
      const start = window.length - size * repetitions;
      let matches = true;
      for (let i = start + size; i < window.length; i++)
        if (window[i]?.key !== window[i - size]?.key) {
          matches = false;
          break;
        }
      if (!matches) continue;
      const current = window.slice(-size);
      const rotations = current.map((_, index) =>
        [...current.slice(index), ...current.slice(0, index)].map((value) => value.key).join(':'),
      );
      const identity = rotations.sort()[0];
      if (this.warned === identity) return;
      this.warned = identity;
      this.warnings++;
      return {
        period: size,
        failed: current.some((value) => value.failed),
        denied: current.some((value) => value.denied),
      };
    }
    this.warned = undefined;
  }
  observe(round: Round) {
    this.rounds++;
    this.duplicates += round.duplicates;
    if (round.waiting) this.waits++;
    if (round.incomplete) this.incomplete++;
    if (round.waiting || round.incomplete || !round.samples.length) {
      this.barrier();
      return;
    }
    const keys: string[] = [];
    let denied = false;
    let failed = false;
    for (const sample of round.samples) {
      this.calls++;
      if (sample.failed) this.errors++;
      if (sample.denied) this.denials++;
      this.nested += sample.children;
      keys.push(sample.key);
      denied ||= sample.denied;
      failed ||= sample.failed;
    }
    const key = evidenceKey(keys);
    if (!key) {
      this.barrier();
      return;
    }
    this.frames.push({ key, denied, failed });
    if (this.frames.length > longest * repetitions) this.frames.shift();
    return this.cycle();
  }
  summary() {
    return {
      calls: this.calls,
      errors: this.errors,
      denied: this.denials,
      warnings: this.warnings,
      rounds: this.rounds,
      waits: this.waits,
      incomplete: this.incomplete,
      nested: this.nested,
      duplicates: this.duplicates,
    };
  }
}
