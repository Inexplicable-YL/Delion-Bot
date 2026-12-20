import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { hostPorts, requestApproval } from '../ports';
import { deniedMessage } from '../agent/sandbox/approve-tool';
import type { ExecutionMode, ScopedDirectory } from '../agent/sandbox/mode';
import { permissionGates } from '../agent/sandbox/permission-gates';
import { runFileAction, type CheckProjectInstructions } from '../agent/sandbox/scoped-files';

const scriptName = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/;
export const maxProgramChars = 262_144;

type SaveInput = {
  name: string;
  scope: 'project' | 'user';
  content: string;
  description?: string;
  overwrite?: boolean;
};

export function runCodeScripts(
  session: string,
  project: ScopedDirectory | undefined,
  checkInstructions?: CheckProjectInstructions,
) {
  const user: { root: ScopedDirectory; directory: string } = {
    root: { host: hostPorts().paths.storage() },
    directory: 'ptc',
  };
  const local = project && { root: project, directory: '.nisyro/ptc' };
  const roots = local ? [local, user] : [user];
  const prefix = ({ root, directory }: typeof user) =>
    root.host.replaceAll('\\', '/').replace(/\/$/, '') + '/' + directory + '/';

  return {
    async catalog(signal: AbortSignal) {
      const paths = await Promise.all(
        roots.map(async (target) => {
          const result = await runFileAction(
            target.root,
            { action: 'ls', path: target.directory, limit: 8192 },
            signal,
          );
          return (result.entries ?? [])
            .filter((name) => name.endsWith('.js') && scriptName.test(name.slice(0, -3)))
            .sort()
            .slice(0, 32)
            .map((name) => prefix(target) + name);
        }),
      );
      return paths.flat();
    },
    async load(path: string, signal: AbortSignal) {
      const requested = path.replaceAll('\\', '/');
      for (const target of roots) {
        const base =
          target === local && requested.startsWith(target.directory + '/')
            ? target.directory + '/'
            : prefix(target);
        if (!requested.startsWith(base)) continue;
        const filename = requested.slice(base.length);
        if (!filename.endsWith('.js') || !scriptName.test(filename.slice(0, -3))) break;
        const modules = new Map<string, string>();
        const pending = new Set([filename]);
        let remaining = maxProgramChars * 4;
        for (const name of pending) {
          if (pending.size > 32) throw new Error('Use at most 32 saved modules.');
          const key = target.directory + '/' + name;
          if (target === local) await checkInstructions?.([key], signal);
          const result = await runFileAction(
            target.root,
            { action: 'read', path: key, limit: remaining + 1 },
            signal,
          );
          if (result.error) throw new Error(result.error);
          const bytes = Buffer.from(result.data ?? '', 'base64');
          remaining -= bytes.length;
          const source = bytes.toString('utf8');
          if (
            remaining < 0 ||
            result.nextByteOffset ||
            result.limited ||
            source.length > maxProgramChars
          )
            throw new Error('Saved script or module graph too large.');
          modules.set(name, source);
          for (const specifier of await hostPorts().scriptImports(source)) {
            if (
              !specifier.startsWith('./') ||
              !specifier.endsWith('.js') ||
              !scriptName.test(specifier.slice(2, -3))
            )
              throw new Error('Only saved sibling modules can be imported.');
            pending.add(specifier.slice(2));
          }
        }
        return { filename, modules };
      }
      throw new Error(
        'Use a path returned by save_run_code_script in this project or the user script directory.',
      );
    },
    saveTool(mode: ExecutionMode): ToolDefinition {
      return {
        name: 'save_run_code_script',
        label: 'Save run_code script',
        description:
          'Save a tested reusable QuickJS program as an ES module. Export default async function(args) { ... } using the current tools. Use static imports from sibling files only, e.g. import {format} from "./format.js". ' +
          (project
            ? 'Prefer project scope in .nisyro/ptc. '
            : 'Only user scope is available here. ') +
          'Get user agreement before sharing across projects with user scope or replacing an existing script. Return the saved path to the user. Run later with run_code({path, args}).',
        executionMode: 'sequential',
        parameters: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              pattern: scriptName.source,
              description: 'File name without extension.',
            },
            scope: { type: 'string', enum: project ? ['project', 'user'] : ['user'] },
            content: {
              type: 'string',
              minLength: 1,
              maxLength: maxProgramChars,
              description:
                'Complete module, e.g. export default async function(args) { return Object.keys(tools) }',
            },
            description: { type: 'string', maxLength: 1024 },
            overwrite: { type: 'boolean', description: 'Default false.' },
          },
          required: ['name', 'scope', 'content'],
        } as ToolDefinition['parameters'],
        async execute(_id, { name, scope, content, description, overwrite }: SaveInput, signal) {
          const target = scope === 'project' ? local : user;
          if (!target || !scriptName.test(name)) throw new Error('Invalid script scope or name.');
          const { root, directory } = target;
          const path = prefix(target) + name + '.js';
          const key = directory + '/' + name + '.js';
          const cancellation = signal ?? new AbortController().signal;
          const decision = permissionGates.file(mode, {
            action: 'write',
            remote: Boolean(root.remote),
            external: target === user,
          });
          if (decision === 'deny') throw new Error('Saving scripts is unavailable in plan mode.');
          if (target === local) await checkInstructions?.([key], cancellation);
          if (decision === 'ask') {
            const approval = await requestApproval({
              kind: 'file',
              session,
              action: 'write',
              path: root.remote ? root.remote.host + ': ' + path : path,
              content,
              signal: cancellation,
            });
            if (!approval.approved)
              throw new Error(deniedMessage('Script save not approved', approval));
          }
          cancellation.throwIfAborted();
          if (!overwrite) {
            const created = await runFileAction(
              root,
              { action: 'mkdir', path: directory, writable: true },
              cancellation,
            );
            if (created.error) throw new Error(created.error);
          }
          const saved = await runFileAction(
            root,
            { action: overwrite ? 'write' : 'create', path: key, content, writable: true },
            cancellation,
          );
          if (saved.error)
            throw new Error(
              saved.error +
                (overwrite ? '' : ' To replace an existing script, pass overwrite:true.'),
            );
          return {
            content: [{ type: 'text', text: JSON.stringify({ path, scope, description }) }],
            details: undefined,
          };
        },
      };
    },
  };
}
