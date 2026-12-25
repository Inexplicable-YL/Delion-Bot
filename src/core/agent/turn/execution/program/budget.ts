export const programLimits = Object.freeze({
  argumentBytes: 2 * 1024 * 1024,
  outstandingBytes: 64 * 1024 * 1024,
  maxKeys: 64,
  keyLength: 128,
  descriptionLength: 256,
  maxBytes: 2 * 1024 * 1024,
  memoryBytes: 32 * 1024 * 1024,
  stackBytes: 512 * 1024,
});
export type ProgramLimits = typeof programLimits;
