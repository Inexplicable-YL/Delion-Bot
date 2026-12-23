import { parse } from '@babel/parser';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const reference = resolve(
  process.argv.slice(2).find((arg) => arg !== '--files') ?? '../minimax-code',
);

function productionFiles(directory: string) {
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter(
      (file) =>
        /\.(?:tsx?|go)$/.test(file) &&
        !/(?:^|[\\/])(?:__tests__|tests?|fixtures|docs)[\\/]|_test\.go$|\.(?:d|test|spec)\.tsx?$/i.test(
          file,
        ),
    )
    .sort()
    .map((file) => join(directory, file));
}

function count(file: string, ranges: readonly [string, string][] = []) {
  const source = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  let code = source;
  if (file.endsWith('.go')) {
    code = source.replace(
      /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60[^\x60]*\x60|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
      (part) => (part.startsWith('/') ? part.replace(/[^\n]/g, ' ') : part),
    );
  } else {
    const tree = parse(source, {
      sourceType: 'module',
      plugins: file.endsWith('.tsx') ? ['typescript', 'jsx'] : ['typescript'],
    });
    for (const { start, end } of (tree.comments ?? []).reverse()) {
      const blank = source.slice(start, end).replace(/[^\n]/g, ' ');
      code = code.slice(0, start) + blank + code.slice(end);
    }
  }
  if (ranges.length) {
    code = ranges
      .map(([first, after]) => {
        const start = code.indexOf(first);
        const end = code.indexOf(after, start + first.length);
        if (start === -1 || end < start)
          throw new Error('Update the permission boundaries in ' + file);
        return code.slice(start, end);
      })
      .join('\n');
  }
  const lines = code.split('\n').filter((line) => line.trim()).length;
  if (process.argv.includes('--files')) console.log(lines, file);
  return lines;
}

function total(files: string[]) {
  return files.reduce((lines, file) => lines + count(file), 0);
}

const local = {
  policy: total(productionFiles('src/core/agent/permissions')),
  sandbox: total(
    productionFiles('src/core/agent/sandbox').filter(
      (file) =>
        !/[\\/](?:skill-|search-pages|command-output|file-inspection|stop-command)/.test(file),
    ),
  ),
  native: total([
    ...productionFiles('helper/scope'),
    ...productionFiles('helper/scopedfs'),
    ...productionFiles('helper/internal/sandbox'),
    'helper/internal/files/scoped.go',
  ]),
  checksAndAudit: total([
    'src/core/agent/session/permissions.ts',
    'src/core/agent/prompt/review-guard.ts',
    'src/core/agent/prompt/plan-mode.ts',
    'src/core/agent/tools/tool-audit.ts',
    'src/core/capabilities/public-web-fetch.ts',
  ]),
  approval: total([
    'src/app/main/permission-request.ts',
    'src/modules/chat/main/permission-requests.ts',
    'src/modules/chat/view/composer/ChatPermissionPicker.tsx',
    ...productionFiles('src/modules/chat/view/permission'),
  ]),
  contracts:
    count('src/core/ports.ts', [
      ['export interface ApprovalGrant', 'export interface Desktop'],
      ['export async function requestApproval', 'export function emit<'],
    ]) +
    count('src/modules/chat/contract.ts', [
      ['const permissionActivity =', 'export type ReplyImageSource'],
      ['  permissionRequests: {', '  localCommandReplies: {'],
    ]),
  modeAndToolBindings:
    count('src/core/agent/pi.ts', [
      ['  permissions?: {', '  restricted?: boolean'],
      ['  let permissionApi:', '  const agentDir ='],
      ['  if (permissions && permissionApi)', '      const catalog = ptc'],
      ['      const snapshot = permissionSnapshot(', '      if (ptc && input.ptc?.scriptCatalog'],
    ]) +
    count('src/core/agent/environment.ts', [
      ['        permissions: {', '              disclosure.deferred.length'],
      ["        if (decision === 'ask' || plan.findings", '        const outcome = await plan.run'],
      ["    if (decision === 'deny') return [];\n    if (mode === 'full')", '  });\n}'],
    ]) +
    count('src/core/agent/session/commands.ts', [
      ['async function permissionReply(', 'export async function runLocalSessionCommand('],
    ]) +
    count('src/core/agent/session/store.ts', [
      ['export function readPermissionMode(', 'export function chatShareDirectory('],
    ]) +
    count('src/core/agent/context/request-prefix.ts', [
      ['export function permissionPrefixChanged(', 'export function segmentStart('],
      ['export function permissionSnapshot(', 'export function projectSnapshot('],
    ]),
  auditStorage: count('src/core/data/schema.ts', [
    ['export const prunePermissionDecisions', 'const modelAttempts'],
    ['const toolAudit =', 'const agentTurns'],
    ['CREATE TABLE IF NOT EXISTS permission_decisions', '    toolAudit,'],
  ]),
  programSandbox: total([
    'src/app/main/quickjs-worker.ts',
    'src/core/capabilities/run-code-scripts.ts',
  ]),
};
const core = productionFiles(join(reference, 'packages/agent-modules/permission/src'));
const runtime = productionFiles(
  join(reference, 'packages/local-runtime-v2/src/service/permission'),
);
if (!core.length || !runtime.length) throw new Error('Both permission source trees are required');
const referenceCore = total(core);
const referenceRuntime = total(runtime);
const lines = Object.values(local).reduce((sum, value) => sum + value, 0);
console.log({
  local,
  reference,
  referenceFiles: { core: core.length, runtime: runtime.length },
  referenceCore,
  referenceRuntime,
  coreDifference: local.policy - referenceCore,
  lines,
  referenceLines: referenceCore + referenceRuntime,
  difference: lines - referenceCore - referenceRuntime,
});
