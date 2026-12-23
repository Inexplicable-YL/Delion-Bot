import { z } from 'zod';
import { rememberHookVersion } from './config-history';
import type { HookDraft, HookConfigReview } from '../../protocol/hook-file-settings';
import { reviewChanges, effectiveRules } from './config-impact';
import { mergeHookDocuments } from './config-merge';
import { retirePolicies, reconcileFilePolicies } from './permission-updates';
import { HookSource, HookDocumentError, hookIssue } from '../../protocol/hook-diagnostics';
import {
  repairHandler,
  editDocument,
  definitionOf,
  survivingTrust,
  type EditableDocument,
} from './file-edits';
import type { HookEdit } from '../../protocol/hook-file-settings';
import { parseHookDocument, type FileEntryIndex } from '../../protocol/hook-document';
import type { HookRule } from '../../protocol/hook-preferences';
import {
  digest,
  checkHookFileSize,
  hookLocation,
  readHookFile,
  replaceHookFile,
  type HookLocation,
} from './config-file';
import { readHookSetting, writeHookSetting } from './settings';

export interface FileHook extends HookRule {
  position: FileEntryIndex;
  origin: 'user' | 'project';
  directoryPath: string;
  dataPath: string;
}

const trustSchema = z.array(z.string());
const template = JSON.stringify({ enabled: true, hooks: {} }, null, 2);

function trustKey(location: HookLocation) {
  return 'hook-trust:' + digest(JSON.stringify([location.projectId, location.root]));
}

function scopeEnabled(location: HookLocation) {
  return (
    location.projectId === null || readHookSetting(trustKey(location) + ':enabled') !== 'false'
  );
}

function trustedIds(location: HookLocation) {
  if (location.projectId === null) return new Set<string>();
  const raw = readHookSetting(trustKey(location));
  return new Set(raw ? trustSchema.parse(JSON.parse(raw)) : []);
}

function entries(text: string, location: HookLocation) {
  const source = new HookSource(text);
  let document;
  try {
    document = parseHookDocument(source.value, process.platform === 'win32', source);
  } catch (error) {
    if (error instanceof z.ZodError)
      throw new Error(hookIssue('HOOK_CONFIG_INVALID', [], source, error));
    throw error;
  }
  const raw = source.value as EditableDocument;
  const duplicates = new Map<string, number>();
  const rules = document.rules.map((rule, index): FileHook => {
    const { id: _id, name: _name, enabled: _enabled, ...definition } = rule;
    const key = digest(JSON.stringify([location.path, definition]));
    const occurrence = duplicates.get(key) ?? 0;
    duplicates.set(key, occurrence + 1);
    const id = key + '-' + occurrence;
    return {
      ...rule,
      id,
      position: document.positions[index]!,
      origin: location.projectId === null ? 'user' : 'project',
      directoryPath: location.directory,
      dataPath: location.data,
      ...(location.projectId !== null && { projectId: location.projectId, scope: 'project' }),
    };
  });
  const problems = document.problems.map((problem) => ({
    ...problem,
    id: digest(JSON.stringify([location.path, problem.position, problem.handler])),
    event: problem.position.event,
  }));
  return { ...document, problems, rules, raw };
}

function parseFile(text: string, location: HookLocation) {
  try {
    return entries(text, location);
  } catch (error) {
    const diagnostic =
      error instanceof HookDocumentError ||
      (error instanceof Error && error.message.startsWith('HOOK_CONFIG_INVALID'))
        ? error.message
        : 'HOOK_INVALID_JSON';
    return {
      enabled: false,
      rules: [],
      problems: [],
      diagnostics: [diagnostic],
      raw: { hooks: {} },
    };
  }
}

async function snapshot(location: HookLocation) {
  const source = await readHookFile(location);
  const trusted = trustedIds(location);
  const text = source ?? template;
  const document = parseFile(text, location);
  const local = scopeEnabled(location);
  const allowedByFile = document.enabled;
  if (!local) document.enabled = false;
  const revision = digest(JSON.stringify([location.path, source, [...trusted], local]));
  return { source, text, revision, document, allowedByFile, trusted };
}

export async function hookConfig(projectId: string | null) {
  const location = hookLocation(projectId);
  const { source, text, revision, document, allowedByFile, trusted } = await snapshot(location);
  return {
    path: location.path,
    exists: source !== null,
    text,
    revision,
    enabled: document.enabled,
    allowedByFile,
    problems: document.problems.map(({ id, event, diagnostic, handler, matcher }) => ({
      id,
      event,
      diagnostic,
      handler,
      matcher,
    })),
    diagnostics: document.diagnostics,
    entries: document.rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      definition: definitionOf(document.raw, rule),
      format: rule.format ?? ('native' as const),
      event: rule.event,
      matcher: rule.matcher,
      condition: rule.condition,
      command: rule.value,
      args: rule.args,
      shell: rule.shell,
      enabled: rule.enabled,
      allowApproval: rule.allowApproval === true,
      trusted: projectId === null || trusted.has(rule.id),
    })),
  };
}

export async function reviewHookConfig(input: HookDraft): Promise<HookConfigReview> {
  const { projectId, revision, text, base } = input;
  checkHookFileSize(text);
  checkHookFileSize(base);
  const location = hookLocation(projectId);
  const current = await snapshot(location);
  const rebased = current.revision !== revision;
  const before = effectiveRules(current.document.rules, current.document.enabled, current.trusted);
  const candidate = parseFile(text, location);
  const invalid = (diagnostics: string[], conflicts: string[] = []) => ({
    revision: current.revision,
    rebased,
    text,
    diagnostics,
    conflicts,
    changes: [],
    before: before.summary,
    after: before.summary,
  });
  if (candidate.diagnostics.length) return invalid(candidate.diagnostics);
  let proposed = text;
  if (rebased) {
    if (current.text === base) return invalid([], ['trust']);
    if (current.document.diagnostics.length)
      return invalid(current.document.diagnostics, ['hooks']);
    const previous = parseFile(base, location);
    if (previous.diagnostics.length) return invalid([], ['hooks']);
    const merged = mergeHookDocuments(previous.raw, current.document.raw, candidate.raw);
    if (merged.conflicts.length) return invalid([], merged.conflicts);
    proposed = merged.text;
    checkHookFileSize(proposed);
  }
  const document = rebased ? parseFile(proposed, location) : candidate;
  if (document.diagnostics.length) return invalid(document.diagnostics);
  const after = effectiveRules(
    document.rules,
    document.enabled && scopeEnabled(location),
    current.trusted,
  );
  return {
    revision: current.revision,
    rebased,
    text: proposed,
    diagnostics: [],
    conflicts: [],
    changes: reviewChanges(before.rules, after.rules),
    before: before.summary,
    after: after.summary,
  };
}

interface ConfigChange {
  projectId: string | null;
  revision: string;
  text?: string;
  trust?: { id: string; enabled: boolean };
  edit?: HookEdit;
}

const pending = new Set<string>();

export async function updateHookConfig({ projectId, revision, text, trust, edit }: ConfigChange) {
  const location = hookLocation(projectId);
  if (pending.has(location.path)) throw new Error('HOOK_CONFIG_CHANGED');
  pending.add(location.path);
  try {
    const current = await snapshot(location);
    if (current.revision !== revision) throw new Error('HOOK_CONFIG_CHANGED');
    let { trusted } = current;
    let rules = current.document.rules;
    if (edit?.type === 'setScopeEnabled' && projectId !== null) {
      writeHookSetting(trustKey(location) + ':enabled', edit.enabled);
    } else if (edit?.type === 'repair') {
      const problem = current.document.problems.find((item) => item.id === edit.id);
      if (!problem) throw new Error('HOOK_CONFIG_CHANGED');
      const proposed = repairHandler(current.document.raw, problem.position, edit.handler);
      const next = parseFile(proposed, location);
      if (
        next.problems.length >= current.document.problems.length ||
        next.rules.length !== rules.length + Number(edit.handler !== null)
      ) {
        throw new Error(next.diagnostics.join('\n') || 'HOOK_CONFIG_INVALID');
      }
      const added =
        edit.handler !== null
          ? next.rules.find(
              (rule) =>
                rule.position.event === problem.position.event &&
                rule.position.group === problem.position.group &&
                rule.position.handler === problem.position.handler,
            )
          : undefined;
      const survivors = next.rules.filter((rule) => rule !== added);
      trusted = survivingTrust(
        survivors,
        rules.map((rule) => rule.id),
        trusted,
      );
      await replaceHookFile(location, current.source, proposed);
      rules = next.rules;
    } else if (edit) {
      if (current.document.diagnostics.length) throw new Error('HOOK_CONFIG_INVALID');
      const proposal = editDocument(current.document.raw, rules, edit);
      const next = parseFile(proposal.text, location);
      if (next.diagnostics.length) throw new Error(next.diagnostics.join('\n'));
      trusted = survivingTrust(
        next.rules,
        next.rules.map((rule) => proposal.previous(rule.position)),
        trusted,
      );
      await replaceHookFile(location, current.source, proposal.text);
      rules = next.rules;
    } else if (text !== undefined) {
      const next = parseFile(text, location);
      if (next.diagnostics.length) throw new Error(next.diagnostics.join('\n'));
      await replaceHookFile(location, current.source, text);
      rules = next.rules;
    } else if (trust && projectId !== null) {
      if (!rules.some((rule) => rule.id === trust.id)) throw new Error('HOOK_CONFIG_CHANGED');
      if (trust.enabled) {
        if (!current.allowedByFile || !rules.find((rule) => rule.id === trust.id)?.enabled)
          throw new Error('HOOK_FILE_DISABLED');
        if (!current.document.enabled) {
          trusted.clear();
          writeHookSetting(trustKey(location) + ':enabled', true);
        }
        trusted.add(trust.id);
      } else trusted.delete(trust.id);
    } else throw new Error('HOOK_CONFIG_INVALID');
    if (projectId !== null)
      writeHookSetting(
        trustKey(location),
        rules.filter((rule) => trusted.has(rule.id)).map((rule) => rule.id),
      );
    const updated = await hookConfig(projectId);
    if (!trust && !(projectId !== null && edit?.type === 'setScopeEnabled'))
      rememberHookVersion(location, current, updated.text);
    const activeIds = new Set(
      updated.enabled
        ? updated.entries.filter((entry) => entry.enabled && entry.trusted).map((entry) => entry.id)
        : [],
    );
    const active = rules.filter((rule) => activeIds.has(rule.id));
    retirePolicies(current.document.rules, active);
    commitRules(location, active);
    return updated;
  } finally {
    pending.delete(location.path);
  }
}

interface ConfigResult {
  rules: FileHook[];
  diagnostics: string[];
}

interface SharedScope {
  readers: Set<ScopeReader>;
  active: FileHook[];
  current?: { source: string | null; document: ReturnType<typeof parseFile> };
  loading?: Promise<string | null>;
}

const scopes = new Map<string, SharedScope>();

function commitRules(location: HookLocation, rules: FileHook[]) {
  const scope = scopes.get(location.path);
  if (!scope) return;
  scope.current = undefined;
  scope.loading = undefined;
  const retained = new Set(rules.map((rule) => rule.id));
  retirePolicies(scope.active, rules);
  scope.active = rules;
  for (const reader of scope.readers) {
    reader.rules = reader.rules.filter((rule) => retained.has(rule.id));
  }
}

function activeEntries(document: ReturnType<typeof parseFile>, location: HookLocation) {
  if (!document.enabled || !scopeEnabled(location)) return [];
  const trusted = trustedIds(location);
  return document.rules.filter(
    (rule) => rule.enabled && (rule.origin === 'user' || trusted.has(rule.id)),
  );
}

class ScopeReader {
  rules: FileHook[] = [];
  private scope?: SharedScope;
  constructor(readonly location: HookLocation) {}

  private attach() {
    const scope: SharedScope = scopes.get(this.location.path) ?? { readers: new Set(), active: [] };
    scope.readers.add(this);
    scopes.set(this.location.path, scope);
    this.scope = scope;
    return scope;
  }

  close() {
    const scope = this.scope;
    if (!scope) return;
    scope.readers.delete(this);
    if (!scope.readers.size) scopes.delete(this.location.path);
    this.scope = undefined;
    this.rules = [];
  }

  async read(preview: boolean): Promise<ConfigResult> {
    const scope = preview ? undefined : this.attach();
    const read = scope?.loading ?? readHookFile(this.location);
    if (scope) scope.loading = read;
    let timer: NodeJS.Timeout | undefined;
    try {
      const source = await Promise.race([
        read,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('HOOK_CONFIG_TIMEOUT')), 500);
        }),
      ]);
      if (scope && (this.scope !== scope || pending.has(this.location.path)))
        return { rules: [], diagnostics: ['HOOK_CONFIG_CHANGED'] };
      const cached = scope?.current;
      if (scope && scope.loading !== read && (!cached || cached.source !== source))
        return { rules: [], diagnostics: ['HOOK_CONFIG_CHANGED'] };
      const document =
        cached?.source === source ? cached.document : parseFile(source ?? template, this.location);
      const rules = activeEntries(document, this.location);
      if (scope && cached?.source !== source) {
        reconcileFilePolicies(this.location, rules);
        commitRules(this.location, rules);
        scope.current = { source, document };
      }
      return { rules, diagnostics: document.diagnostics };
    } catch (error) {
      const diagnostic =
        error instanceof Error && /^HOOK_[A-Z_]+$/.test(error.message)
          ? error.message
          : 'HOOK_CONFIG_UNREADABLE';
      return { rules: [], diagnostics: [diagnostic] };
    } finally {
      if (scope?.loading === read) scope.loading = undefined;
      clearTimeout(timer);
    }
  }
}

export class TurnHookFiles {
  private readonly readers: ScopeReader[];
  constructor(projectId: string | null, cwd: string) {
    this.readers = [new ScopeReader(hookLocation(null))];
    if (projectId !== null) this.readers.push(new ScopeReader(hookLocation(projectId, cwd)));
  }

  async refresh(preview = false) {
    const results = await Promise.all(
      this.readers.map(async (reader) => {
        const result = await reader.read(preview);
        reader.rules = result.rules;
        return result.diagnostics;
      }),
    );
    return results.flatMap((diagnostics, index) =>
      diagnostics.map((message) => ({
        origin: index === 0 ? ('user' as const) : ('project' as const),
        message,
      })),
    );
  }

  active() {
    return this.readers.flatMap((reader) => reader.rules);
  }

  close() {
    for (const reader of this.readers) reader.close();
  }
}
