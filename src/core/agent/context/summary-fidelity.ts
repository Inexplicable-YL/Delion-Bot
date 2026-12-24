import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { resultIssues } from './result-issues';

export interface SummaryFidelity {
  files: { total: number; mentioned: number; missing: string[] };
  modifiedFiles: { total: number; mentioned: number; missing: string[] };
  tools: { total: number; mentioned: number; missing: string[] };
  issues: { count: number; mentioned: boolean };
}

export interface SummaryFidelityCounts {
  files: number;
  mentionedFiles: number;
  modifiedFiles: number;
  mentionedModifiedFiles: number;
  tools: number;
  mentionedTools: number;
  issues: number;
  issuesMentioned: boolean;
}

export interface SummaryFileList {
  present: boolean;
  values: string[];
  duplicates: number;
  unclosed: boolean;
}

export interface SummaryFileLists {
  read: SummaryFileList;
  modified: SummaryFileList;
  present: boolean;
}

export interface SummaryFileDiscrepancy {
  kind: 'read' | 'modified';
  missing: string[];
  unexpected: string[];
}

export interface SummaryFilesCheck {
  lists: SummaryFileLists;
  discrepancies: SummaryFileDiscrepancy[];
}

const issueMention =
  /\b(?:fail(?:ed|ing)?|failure|error(?:s)?|broken|blocked|missing|unable|denied|timeout|timed out|exception|crash|unsolved|unfinished|remaining|pending)\b/i;
const sampleLimit = 8;
const fileTool = new Set(['read', 'write', 'edit', 'delete']);

function normalizePath(path: string) {
  return path
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/{2,}/g, '/');
}

function baseName(path: string) {
  const index = path.lastIndexOf('/');
  return index >= 0 ? path.slice(index + 1) : path;
}

function pathKey(path: string) {
  const normalized = normalizePath(path);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function pathArguments(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const path = (value as { path?: unknown }).path;
  return typeof path === 'string' && path.trim() ? normalizePath(path) : undefined;
}

function extractFiles(messages: readonly AgentMessage[]) {
  const records = new Map<string, { path: string; read: boolean; modified: boolean }>();
  const record = (name: string, argumentsValue: unknown) => {
    if (!fileTool.has(name)) return;
    const path = pathArguments(argumentsValue);
    if (!path) return;
    const key = path.toLowerCase();
    const existing = records.get(key) ?? { path, read: false, modified: false };
    if (name === 'read') existing.read = true;
    else existing.modified = true;
    records.set(key, existing);
  };
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content)
        if (block.type === 'toolCall') record(block.name, block.arguments);
    } else if (message.role === 'toolResult') {
      for (const call of message.nestedCalls?.calls ?? []) record(call.name, call.arguments);
    }
  }
  return [...records.values()];
}

function extractTools(messages: readonly AgentMessage[]) {
  const names = new Map<string, string>();
  const record = (name: string) => {
    if (name) names.set(name.toLowerCase(), name);
  };
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content) if (block.type === 'toolCall') record(block.name);
    } else if (message.role === 'toolResult') {
      record(message.toolName);
      for (const call of message.nestedCalls?.calls ?? []) record(call.name);
    }
  }
  return [...names.values()].sort();
}

function issueCount(messages: readonly AgentMessage[]) {
  let count = 0;
  for (const message of messages) {
    if (message.role !== 'toolResult') continue;
    if (message.isError || resultIssues(message)) count++;
  }
  return count;
}

function toolMention(summary: string, name: string) {
  const lower = name.toLowerCase();
  let start = 0;
  while (start <= summary.length) {
    const index = summary.indexOf(lower, start);
    if (index < 0) return false;
    const before = index === 0 || !/[a-z0-9_-]/.test(summary[index - 1]!);
    const end = index + lower.length;
    const after = end === summary.length || !/[a-z0-9_-]/.test(summary[end]!);
    if (before && after) return true;
    start = index + 1;
  }
  return false;
}

function coverage<T extends string>(
  items: readonly T[],
  summary: string,
  mention: (item: T) => boolean,
) {
  const mentioned: T[] = [];
  const missing: T[] = [];
  for (const item of items) {
    if (mention(item)) mentioned.push(item);
    else missing.push(item);
  }
  return {
    total: items.length,
    mentioned: mentioned.length,
    missing: missing.slice(0, sampleLimit),
  };
}

export function summaryFidelity(
  messages: readonly AgentMessage[],
  summary: string,
): SummaryFidelity {
  const normalized = summary.replace(/\\/g, '/').toLowerCase();
  const mentionPath = (path: string) => {
    const normalizedPath = path.toLowerCase();
    if (normalized.includes(normalizedPath)) return true;
    const base = baseName(normalizedPath);
    return base.length >= 3 && normalized.includes(base);
  };
  const files = extractFiles(messages);
  const filePaths = files.map((file) => file.path);
  const modifiedPaths = files.filter((file) => file.modified).map((file) => file.path);
  const tools = extractTools(messages);
  const issues = issueCount(messages);
  return {
    files: coverage(filePaths, normalized, mentionPath),
    modifiedFiles: coverage(modifiedPaths, normalized, mentionPath),
    tools: coverage(tools, normalized, (name) => toolMention(normalized, name)),
    issues: { count: issues, mentioned: issues === 0 || issueMention.test(summary) },
  };
}

export function summaryFidelityCounts(fidelity: SummaryFidelity): SummaryFidelityCounts {
  return {
    files: fidelity.files.total,
    mentionedFiles: fidelity.files.mentioned,
    modifiedFiles: fidelity.modifiedFiles.total,
    mentionedModifiedFiles: fidelity.modifiedFiles.mentioned,
    tools: fidelity.tools.total,
    mentionedTools: fidelity.tools.mentioned,
    issues: fidelity.issues.count,
    issuesMentioned: fidelity.issues.mentioned,
  };
}

function occurrences(text: string, token: string) {
  let count = 0;
  let index = 0;
  while (true) {
    const found = text.indexOf(token, index);
    if (found < 0) return count;
    count++;
    index = found + token.length;
  }
}

function moduleFileList(summary: string, tag: 'read-files' | 'modified-files'): SummaryFileList {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const openCount = occurrences(summary, open);
  const closeCount = occurrences(summary, close);
  const values: string[] = [];
  let duplicates = 0;
  let cursor = 0;
  while (cursor < summary.length) {
    const start = summary.indexOf(open, cursor);
    if (start < 0) break;
    const end = summary.indexOf(close, start + open.length);
    if (end < 0) break;
    const seen = new Set<string>();
    for (const raw of summary.slice(start + open.length, end).split(/\r?\n/)) {
      const value = normalizePath(raw);
      if (!value) continue;
      const key = pathKey(value);
      if (seen.has(key)) duplicates++;
      else {
        seen.add(key);
        values.push(value);
      }
    }
    cursor = end + close.length;
  }
  return {
    present: openCount > 0,
    values,
    duplicates,
    unclosed: openCount !== closeCount,
  };
}

export function summaryFileLists(summary: string): SummaryFileLists {
  const read = moduleFileList(summary, 'read-files');
  const modified = moduleFileList(summary, 'modified-files');
  return { read, modified, present: read.present || modified.present };
}

function compareList(
  kind: 'read' | 'modified',
  actual: readonly string[],
  expected: readonly string[] | undefined,
): SummaryFileDiscrepancy[] {
  if (!expected) return [];
  const actualKeys = new Set(actual.map(pathKey));
  const expectedKeys = new Map<string, string>();
  for (const path of expected) {
    const key = pathKey(path);
    if (key) expectedKeys.set(key, normalizePath(path));
  }
  const missing = [...expectedKeys.entries()]
    .filter(([key]) => !actualKeys.has(key))
    .map(([, path]) => path);
  const unexpected = actual.filter((path) => !expectedKeys.has(pathKey(path)));
  if (!missing.length && !unexpected.length) return [];
  return [{ kind, missing, unexpected }];
}

export function normalizeFileLists(readFiles: readonly string[], modifiedFiles: readonly string[]) {
  const seen = new Set<string>();
  const unique = (paths: readonly string[]) =>
    paths
      .filter((path) => {
        const key = pathKey(path);
        return !seen.has(key) && seen.add(key);
      })
      .sort();
  const modified = unique(modifiedFiles);
  return { readFiles: unique(readFiles), modifiedFiles: modified };
}

export function formatFileLists(readFiles: readonly string[], modifiedFiles: readonly string[]) {
  const lists = normalizeFileLists(readFiles, modifiedFiles);
  return [
    lists.readFiles.length ? `<read-files>\n${lists.readFiles.join('\n')}\n</read-files>` : '',
    lists.modifiedFiles.length
      ? `<modified-files>\n${lists.modifiedFiles.join('\n')}\n</modified-files>`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function stripFileLists(summary: string) {
  return summary.replace(/<(read|modified)-files>[\s\S]*?<\/\1-files>/g, '').trim();
}

export function summaryFilesCheck(
  summary: string,
  details?: { readFiles?: readonly string[]; modifiedFiles?: readonly string[] },
): SummaryFilesCheck {
  const lists = summaryFileLists(summary);
  if (!lists.present) return { lists, discrepancies: [] };
  return {
    lists,
    discrepancies: [
      ...compareList('read', lists.read.values, details?.readFiles),
      ...compareList('modified', lists.modified.values, details?.modifiedFiles),
    ],
  };
}
