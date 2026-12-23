import { isAbsolute, relative, resolve, sep, parse } from 'node:path';
import { homedir } from 'node:os';
import { domainToASCII } from 'node:url';
import type { HookPolicy } from '../../protocol/hook-access';
import { targetMatches } from '../../protocol/hook-matching';
import { evaluateCondition } from './matching';
import type { HookPayload, HookInput } from './events';
import { hookPath } from './tool-input';
import { inspectCommand } from './command-condition';

type PolicyRule = HookPolicy['allow'][number];
const fileTools = new Set(['read', 'edit', 'write', 'mkdir', 'find', 'grep', 'ls', 'delete']);

function normalized(value: string) {
  return process.platform === 'win32' ? value.toLowerCase().replaceAll('\\', '/') : value;
}

function pathParts(value: string) {
  return normalized(value)
    .split('/')
    .filter((part) => part && part !== '.');
}

function localName(directory: string, path: string) {
  const suffix = relative(directory, path);
  if (suffix === '..' || suffix.startsWith('..' + sep) || isAbsolute(suffix)) return;
  return suffix;
}

function fileCandidates(pattern: string, path: string, cwd: string) {
  const file = hookPath(path, cwd);
  const glob = normalized(pattern);
  if (glob.startsWith('~/')) return { name: localName(homedir(), file), pattern: glob.slice(2) };
  if (glob.startsWith('//')) return { name: normalized(file), pattern: glob.slice(1) };
  if (isAbsolute(pattern) && !glob.startsWith('/'))
    return { name: normalized(file), pattern: glob };
  if (glob.startsWith('/') && parse(file).root === '/') {
    const absolute = normalized(file);
    if (absolute === glob || glob.startsWith(normalized(cwd) + '/'))
      return { name: absolute, pattern: glob };
  }
  const patternName = glob.startsWith('/') ? glob.slice(1) : glob;
  return { name: localName(cwd, file), pattern: patternName };
}

function matchSegment(pattern: string, value: string) {
  let row = new Uint8Array(value.length + 1);
  row[0] = 1;
  for (const part of pattern) {
    const next = new Uint8Array(value.length + 1);
    if (part === '*') next[0] = row[0]!;
    for (let j = 1; j <= value.length; j++) {
      if (part === '*') next[j] = next[j - 1] || row[j]!;
      else if (part === '?' || value[j - 1] === part) next[j] = row[j - 1]!;
    }
    row = next;
  }
  return row[value.length] === 1;
}

export function permissionPathMatches(pattern: string, path: string, cwd: string) {
  const candidate = fileCandidates(pattern, path, cwd);
  if (candidate.name === undefined) return false;
  const segments = pathParts(candidate.name);
  const pieces = pathParts(candidate.pattern);
  if (pieces.includes('..')) return false;
  let active = new Set([0]);
  for (const piece of pieces) {
    const next = new Set<number>();
    if (piece === '**') {
      const first = Math.min(...active);
      for (let i = first; i <= segments.length; i++) next.add(i);
    } else {
      for (const index of active) {
        const segment = segments[index];
        if (segment !== undefined && matchSegment(piece, segment)) next.add(index + 1);
      }
    }
    if (!next.size) return false;
    active = next;
  }
  return active.has(segments.length);
}

function hostOf(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
    return parsed.hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return;
  }
}

function matchesDomain(pattern: string, url: string) {
  const host = hostOf(url);
  if (!host) return false;
  const expected = pattern.slice('domain:'.length).trim().toLowerCase().replace(/\.$/, '');
  const suffix = expected.startsWith('*.');
  const name = domainToASCII(suffix ? expected.slice(2) : expected);
  if (!name) return false;
  return suffix ? host.endsWith('.' + name) : host === name;
}

function targetPath(input: HookPayload) {
  const request = input.permission_request;
  if (request && 'path' in request && typeof request.path === 'string') return request.path;
  const path = input.tool_input?.path ?? input.tool_input?.file_path;
  if (typeof path === 'string') return path;
}

function exactCommandMatch(pattern: string, command: string) {
  if (pattern.endsWith(':*')) {
    const prefix = pattern.slice(0, -2).trim();
    return command === prefix || command.startsWith(prefix + ' ');
  }
  return matchSegment(pattern, command);
}

function approvesCommand(pattern: string, command: string, input: HookPayload) {
  const shell =
    input.shell ??
    (input.tool_name === 'bash'
      ? 'bash'
      : input.tool_name === 'powershell'
        ? 'powershell'
        : process.platform === 'win32'
          ? 'cmd'
          : 'bash');
  const analysis = inspectCommand(pattern, command, shell);
  if (!analysis.entire) return false;
  return shell === 'bash' ? exactCommandMatch(pattern, command.trim()) : true;
}

export function permissionRuleMatches(
  item: PolicyRule,
  input: HookPayload,
  cwd: string,
  approval = false,
) {
  const name = input.tool_name;
  if (!name) return false;
  const content = item.ruleContent;
  const matchedName = targetMatches(item.toolName, name);
  if (matchedName && content) {
    if (fileTools.has(name)) {
      const path = targetPath(input);
      return !!path && permissionPathMatches(content, path, cwd);
    }
    if (name === 'web_fetch' && content.startsWith('domain:')) {
      const url = input.tool_input?.url;
      return typeof url === 'string' && matchesDomain(content, url);
    }
    if (approval && ['command', 'powershell', 'bash'].includes(name)) {
      const command = input.tool_input?.command;
      return typeof command === 'string' && approvesCommand(content, command, input);
    }
    if (name === 'task') {
      const agent = input.tool_input?.readOnly === true ? 'Explore' : 'general-purpose';
      return content === agent;
    }
  }
  const match = evaluateCondition(
    { matcher: item.toolName, condition: content ?? '' },
    input,
    name,
    cwd,
  );
  return match.matched && (!approval || match.approvable);
}

function proposedRule(input: HookInput): PolicyRule | undefined {
  const name = input.tool_name;
  if (!name || !input.permission_suggestions?.length) return;
  if (input.mcp_server) return { toolName: name };
  const tool = name.toLowerCase();
  if (fileTools.has(tool)) {
    const path = targetPath(input);
    if (!path || /[*?]/.test(path)) return;
    const full = resolve(input.cwd, path);
    return { toolName: name, ruleContent: process.platform === 'win32' ? full : '/' + full };
  }
  if (tool === 'webfetch' || tool === 'web_fetch') {
    const url = input.tool_input?.url;
    const host = typeof url === 'string' ? hostOf(url) : undefined;
    if (host) return { toolName: name, ruleContent: 'domain:' + host };
    return;
  }
  const command = input.tool_input?.command;
  if (
    typeof command === 'string' &&
    !/[*?]/.test(command) &&
    command.length <= 1024 &&
    approvesCommand(command, command, input)
  )
    return { toolName: name, ruleContent: command };
}

export function permissionSuggestions(input: HookInput) {
  const proposal = proposedRule(input);
  if (!proposal || (proposal.ruleContent && proposal.ruleContent.length > 1024)) return [];
  return [{ type: 'addRules', rules: [proposal], behavior: 'allow', destination: 'session' }];
}
