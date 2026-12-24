import { z } from 'zod';

export const retentionPolicySchema = z.object({
  logDays: z.int().min(1).max(90).default(7),
  logMegabytes: z.int().min(8).max(512).default(64),
  recordDays: z.int().min(7).max(90).default(90),
  taskDays: z.int().min(1).max(365).default(30),
  artifactDays: z.int().min(1).max(90).default(30),
});
export type RetentionPolicy = z.output<typeof retentionPolicySchema>;

export const healthLevels = ['ok', 'warning', 'error'] as const;
const healthLevel = z.enum(healthLevels);
export type HealthLevel = z.output<typeof healthLevel>;

const count = z.int().nonnegative();

export const crashKinds = [
  'uncaught-exception',
  'unhandled-rejection',
  'render-process-gone',
  'child-process-gone',
  'renderer-error',
  'startup-failure',
  'unclean-exit',
] as const;
export type CrashKind = (typeof crashKinds)[number];

export const sweepReportSchema = z.object({
  at: z.number(),
  areas: z.array(z.object({ area: z.string(), removed: count, bytes: count, failed: count })),
});
export type SweepReport = z.output<typeof sweepReportSchema>;

export const diagnosticsHealthSchema = z.object({
  checkedAt: z.number(),
  deep: z.boolean(),
  status: healthLevel,
  database: z.object({
    status: healthLevel,
    bytes: count,
    walBytes: count,
    checked: z.boolean(),
    problems: z.array(z.string()),
  }),
  migrations: z.object({
    status: healthLevel,
    applied: count,
    expected: count,
    missing: z.array(z.string()),
    unknown: z.array(z.string()),
    lastAppliedAt: z.string().nullable(),
  }),
  tables: z.array(z.object({ name: z.string(), rows: count, limit: count.nullable() })),
  writes: z.object({
    status: healthLevel,
    failures: count,
    dropped: count,
    corrupt: count,
    repaired: count,
    truncated: count,
    pending: count,
    lastFailureAt: z.string().nullable(),
  }),
  counters: z.array(
    z.object({
      kind: z.enum(['write-failure', 'dropped', 'truncated', 'corrupt', 'repaired']),
      area: z.string(),
      count,
      lastAt: z.string(),
      lastCode: z.string().nullable(),
    }),
  ),
  log: z.object({
    status: healthLevel,
    enabled: z.boolean(),
    files: count,
    bytes: count,
    limitBytes: count,
    pending: count,
    failures: count,
  }),
  crashes: z.object({
    status: healthLevel,
    total: count,
    corrupt: count,
    uncleanExit: z.boolean(),
    recent: z.array(z.object({ at: z.string(), kind: z.enum(crashKinds), process: z.string() })),
  }),
  sessions: z.object({
    status: healthLevel,
    total: count,
    checked: count,
    ok: count,
    interrupted: count,
    repaired: count,
    damaged: count,
    unreadable: count,
    missing: count,
    skipped: count,
  }),
  storage: z.object({
    status: healthLevel,
    freeBytes: z.number().nullable(),
    areas: z.array(z.object({ area: z.string(), files: count, bytes: count })),
  }),
  lastSweep: sweepReportSchema.nullable(),
});
export type DiagnosticsHealth = z.output<typeof diagnosticsHealthSchema>;

export const bundleLevels = ['minimal', 'standard', 'extended'] as const;
export const bundleRequestSchema = z.object({
  level: z.enum(bundleLevels).default('standard'),
  days: z.int().min(1).max(30).default(3),
});
export type BundleRequest = z.output<typeof bundleRequestSchema>;
export type BundleLevel = BundleRequest['level'];

export const bundleNameSchema = z
  .string()
  .regex(/^nisyro-diagnostics-\d{8}-\d{6}-[\da-f]{4}\.zip$/);

export const bundleSchema = z.object({
  name: bundleNameSchema,
  createdAt: z.number(),
  bytes: count,
});
export type DiagnosticBundle = z.output<typeof bundleSchema>;

export const bundleResultSchema = bundleSchema.extend({
  level: z.enum(bundleLevels),
  sha256: z.string(),
  files: count,
  omitted: count,
  redactions: count,
});
export type BundleResult = z.output<typeof bundleResultSchema>;

export const diagnosticsProcedures = {
  diagnosticsHealth: {
    input: z.object({ deep: z.boolean().default(false) }),
    output: diagnosticsHealthSchema,
  },
  resetDiagnosticCounters: { input: z.undefined(), output: z.void() },
  diagnosticsRetention: { input: z.undefined(), output: retentionPolicySchema },
  setDiagnosticsRetention: {
    input: retentionPolicySchema.partial(),
    output: retentionPolicySchema,
  },
  diagnosticBundles: { input: z.undefined(), output: z.array(bundleSchema) },
  createDiagnosticBundle: { input: bundleRequestSchema, output: bundleResultSchema },
  revealDiagnosticBundle: { input: bundleNameSchema, output: z.void() },
  saveDiagnosticBundle: { input: bundleNameSchema, output: z.string().nullable() },
  deleteDiagnosticBundle: { input: bundleNameSchema, output: z.void() },
};
