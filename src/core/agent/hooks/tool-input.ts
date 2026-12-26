import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { z } from 'zod';
import type { JsonValue } from '@earendil-works/pi-ai';
import type { HookFormat } from '../../protocol/hook-preferences';
import { searchProjection } from './search-adapter';
import { editBlocks, patchCommand, readPatch } from './patch';
import { hookSubagentName } from '../tasks/subagent-types';
import { readSubagentType } from '../session/store';

type Arguments = Record<string, unknown>;
type Replacement = Record<string, JsonValue>;

export function hookSubagentNameFor(input: Arguments) {
  const stored =
    input.agent === undefined && typeof input.taskId === 'string' && input.taskId
      ? readSubagentType(input.taskId)
      : undefined;
  return hookSubagentName(input, stored);
}
const jsonObject = z.record(z.string(), z.json());

interface Projection {
  name: string;
  input: Arguments;
  restore?: (value: Replacement) => Arguments;
}

export function hookPath(path: string, cwd: string) {
  if (path === '~') return homedir();
  if (/^~[\\/]/.test(path)) return resolve(homedir(), path.slice(2));
  return resolve(cwd, path);
}

function absoluteFile(input: Arguments, cwd: string) {
  if (typeof input.path !== 'string' || !input.path) return;
  return hookPath(input.path, cwd);
}

const codexShell = z.strictObject({ command: z.string().min(1) });
const compatibleShell = z.strictObject({
  command: z.string().min(1),
  timeout: z.number().positive().optional(),
  run_in_background: z.boolean().optional(),
  description: z.string().optional(),
});
const file = z.object({ file_path: z.string().min(1) });
const read = file
  .extend({
    offset: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).optional(),
  })
  .strict();
const write = file.extend({ content: z.string() }).strict();
const edit = file
  .extend({
    old_string: z.string().min(1),
    new_string: z.string(),
    replace_all: z.literal(false).optional(),
  })
  .strict();
const agent = z.strictObject({
  prompt: z.string(),
  description: z.string().optional(),
  subagent_type: z.string().optional(),
  model: z.string().optional(),
  run_in_background: z.boolean().optional(),
  resume: z.string().optional(),
});

function shellProjection(input: Arguments, format: HookFormat, shell?: string): Projection {
  if (format === 'codex')
    return {
      name: 'Bash',
      input: { command: input.command },
      restore(value) {
        const { command } = codexShell.parse(value);
        return { ...input, command };
      },
    };
  const { timeout, background, command, ...rest } = input;
  return {
    name:
      shell === 'powershell' || (!shell && process.platform === 'win32') ? 'PowerShell' : 'Bash',
    input: {
      command,
      ...(typeof timeout === 'number' && { timeout: timeout * 1000 }),
      ...(typeof background === 'boolean' && { run_in_background: background }),
    },
    restore(value) {
      const proposed = compatibleShell.parse(value);
      return {
        ...rest,
        command: proposed.command,
        ...(proposed.timeout !== undefined && { timeout: proposed.timeout / 1000 }),
        ...(proposed.run_in_background !== undefined && { background: proposed.run_in_background }),
      };
    },
  };
}

function fileProjection(
  name: string,
  input: Arguments,
  path: string,
  format: HookFormat,
): Projection | undefined {
  if (format === 'codex') {
    const command = patchCommand(name, path, input);
    if (!command) return;
    return {
      name: 'apply_patch',
      input: { command },
      restore(value) {
        const edited = codexShell.parse(value);
        const changed = readPatch(edited.command, name, Array.isArray(input.edits));
        return { ...input, ...changed, path: changed.path === path ? input.path : changed.path };
      },
    };
  }
  const { path: original, ...rest } = input;
  if (name === 'read' || name === 'write') {
    const schema = name === 'read' ? read : write;
    const normalized = schema.safeParse({ ...rest, file_path: path });
    if (!normalized.success) return;
    return {
      name: name === 'read' ? 'Read' : 'Write',
      input: normalized.data,
      restore(value) {
        const { file_path, ...fields } = schema.parse(value);
        return { path: file_path === path ? original : file_path, ...fields };
      },
    };
  }
  const changes = editBlocks(input);
  if (name !== 'edit' || !changes) return;
  if (changes.length > 1) {
    const batch = file.extend({ edits: z.array(edit.omit({ file_path: true })).min(1) }).strict();
    return {
      name: 'MultiEdit',
      input: {
        file_path: path,
        edits: changes.map((change) => ({
          old_string: change.oldText,
          new_string: change.newText,
          replace_all: false,
        })),
      },
      restore(value) {
        const parsed = batch.parse(value);
        return {
          ...input,
          path: parsed.file_path === path ? original : parsed.file_path,
          edits: parsed.edits.map((change) => ({
            oldText: change.old_string,
            newText: change.new_string,
          })),
        };
      },
    };
  }
  const change = changes[0]!;
  return {
    name: 'Edit',
    input: {
      file_path: path,
      old_string: change.oldText,
      new_string: change.newText,
      replace_all: false,
    },
    restore(value) {
      const parsed = edit.parse(value);
      const replacement = { oldText: parsed.old_string, newText: parsed.new_string };
      return {
        ...input,
        path: parsed.file_path === path ? original : parsed.file_path,
        ...(Array.isArray(input.edits) ? { edits: [replacement] } : replacement),
      };
    },
  };
}

function agentProjection(input: Arguments): Projection {
  const { description, prompt, model, background, taskId, ...rest } = input;
  const type = hookSubagentNameFor(input);
  return {
    name: 'Agent',
    input: {
      prompt,
      subagent_type: type,
      ...(description !== undefined && { description }),
      ...(model !== undefined && { model }),
      ...(background !== undefined && { run_in_background: background }),
      ...(taskId !== undefined && { resume: taskId }),
    },
    restore(value) {
      const proposed = agent.parse(value);
      if (proposed.subagent_type && proposed.subagent_type !== type)
        throw new Error('HOOK_INVALID_AGENT_TYPE');
      return {
        ...rest,
        prompt: proposed.prompt,
        ...(proposed.model !== undefined && { model: proposed.model }),
        ...(proposed.description !== undefined && { description: proposed.description }),
        ...(proposed.run_in_background !== undefined && { background: proposed.run_in_background }),
        ...(proposed.resume !== undefined && { taskId: proposed.resume }),
      };
    },
  };
}

function project(
  name: string,
  input: Arguments,
  format: HookFormat,
  cwd: string,
  shell?: string,
): Projection {
  if (format === 'native') return { name, input };
  if (
    (name === 'command' || name === 'bash' || name === 'powershell') &&
    typeof input.command === 'string'
  )
    return shellProjection(input, format, name === 'command' ? shell : name);
  if (name === 'read' || name === 'write' || name === 'edit') {
    const path = absoluteFile(input, cwd);
    const projected = path && fileProjection(name, input, path, format);
    if (projected) return projected;
  }
  if (format === 'claude') {
    if (name === 'task') return agentProjection(input);
    if (name === 'web_fetch') return { name: 'WebFetch', input };
    if (name === 'web_search') return { name: 'WebSearch', input };
    if (name === 'find' || name === 'grep') return searchProjection(name, input);
  }
  if (format === 'codex' && name === 'task') return { name: 'spawn_agent', input };
  return { name, input };
}

export function projectTool(
  name: string,
  input: Arguments,
  format: HookFormat,
  cwd: string,
  shell?: string,
) {
  const result = project(name, input, format, cwd, shell);
  return {
    name: result.name,
    input: result.input,
    restore(value: Replacement): Replacement {
      if (!result.restore) return value;
      return jsonObject.parse(
        isDeepStrictEqual(result.input, value) ? input : result.restore(value),
      );
    },
  };
}
