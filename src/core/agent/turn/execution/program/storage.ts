import type { SavedValues } from '../../../../capabilities/catalog/stored';
import { programLimits } from './budget';

type Entry = SavedValues extends Map<string, infer V> ? V : never;
function same(a: Entry | undefined, b: Entry | undefined) {
  return a === b || (a?.json === b?.json && a?.description === b?.description);
}
function changed(before: SavedValues, after: SavedValues) {
  const keys = new Set<string>();
  for (const [key, entry] of before) if (!same(entry, after.get(key))) keys.add(key);
  for (const key of after.keys()) if (!before.has(key)) keys.add(key);
  return keys;
}
function fits(values: SavedValues) {
  if (values.size > programLimits.maxKeys) return false;
  let bytes = 0;
  for (const [key, entry] of values) {
    bytes +=
      Buffer.byteLength(key) + Buffer.byteLength(entry.json) + Buffer.byteLength(entry.description);
    if (bytes > programLimits.maxBytes) return false;
  }
  return true;
}
export class ProgramStorageConflict extends Error {
  constructor() {
    super(
      'Stored values changed while the program was running. Its storage changes were not committed. Inspect current values and check completed effects before retrying.',
    );
    this.name = 'ProgramStorageConflict';
  }
}
export class ProgramStorage {
  private current: SavedValues = new Map();
  get snapshot() {
    return this.current;
  }
  commit(
    base: SavedValues,
    proposed: SavedValues,
    reads: readonly string[] | 'all',
    accept: () => void,
  ) {
    const live = this.current;
    let next = live;
    if (live === base) {
      if (changed(base, proposed).size) next = proposed;
    } else {
      const edits = changed(base, proposed);
      const concurrent = changed(base, live);
      if (edits.size) {
        if (reads === 'all' ? concurrent.size > 0 : reads.some((key) => concurrent.has(key)))
          throw new ProgramStorageConflict();
        next = new Map(live);
        for (const key of edits) {
          if (concurrent.has(key)) throw new ProgramStorageConflict();
          const value = proposed.get(key);
          if (value) next.set(key, value);
          else next.delete(key);
        }
        if (!fits(next)) throw new ProgramStorageConflict();
      }
    }
    accept();
    this.current = next;
  }
}
