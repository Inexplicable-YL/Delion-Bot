import { createHash } from 'node:crypto';
import { t } from '../../protocol/i18n';
import type { ApprovalGrant } from '../../ports';
import { commandSegments, literalPipelines, type Shell } from '../sandbox/command-names';
import type { SessionPolicy, SandboxMode } from '../sandbox/mode';
import { vcsReadCommands } from '../sandbox/read-vcs';
import { taskDefinition } from './task-definition';
import {
  deletesRoot,
  inspectFromDirectory,
  windowsRedirections,
  certainOutside,
  commandEffects,
} from './boundary';
import { pathRisk, sensitivePath, pathCapability } from './paths';
import { parseScriptPlainCommands } from './shell/bash-ast';
import {
  dynamicShellSyntax,
  checkDangerousPatterns,
  commandHasExecutedHeredocBody,
  commandHasShellScriptHeredocBody,
  getShellPermissionCheckSurface,
  stripDataHeredocBodies,
} from './shell/bash-safety-scan';
import { splitCommand } from './shell/bash-split';
import { unwrapBashCommandWrappers, unwrapCommandWrappers } from './shell/bash-wrapper-unwrap';
import {
  allPipeToShellAreInlineLiteralC,
  matchHardBlockedBash,
  matchSecretReadForm,
  PIPE_TO_SHELL_PATTERN,
} from './shell/dangerous-patterns';
import {
  commandChangesDirectory,
  extractBashPathIntents,
  type PathCapabilityIntent,
} from './shell/path-intents';
import { verifiedRead } from './shell/inspection';
import { tokenizeSimplePowerShell } from './shell/safe-command';
import { detectSlowCommand } from './shell/slow-command-scan';
import { inlineEffect } from './shell/inline';
import { nativeEffects } from './shell/native-effects';
import { pipelineEffects } from './operands/powershell';
import { combine, effects } from './operands/effects';
import { repositoryEffect } from './shell/repository';
import { commandNetworkRisk } from './network';
import { serviceEffect } from './operands/service';
import { sensitiveValue } from './credentials';
import type { ReviewAction } from './review';

export interface CommandInput {
  command: string;
  shell: Shell | 'sh';
  background: boolean;
  readOnly: boolean;
  escalation?: SandboxMode;
}

type CommandDecision =
  | { decision: 'outside'; target: string }
  | { decision: 'deny'; error: string }
  | { decision: 'allow'; reads?: NonNullable<ReturnType<typeof vcsReadCommands>> }
  | {
      decision: 'ask';
      reason?: string;
      projectScript?: string;
      grant?: ApprovalGrant;
      review?: ReviewAction;
    };

const destructive =
  /^(?:rm|rmdir|unlink|shred|del|erase|rd|remove-item|ri|clear-content|clear-item|truncate)$/i;
const unsafeExecution =
  /(?:^|[|;&\s])(?:sudo|su|runas|invoke-expression|iex|eval|start-process|schtasks)(?:\.exe)?(?:\s|$)/i;

function plainCommands(command: string, shell: Shell) {
  if (/[\p{Cf}\r\n]/u.test(command)) return;
  if (shell === 'powershell') {
    if (/[@#%*?[\]~]/.test(command)) return;
    const tokens = tokenizeSimplePowerShell(command);
    return tokens?.length ? [tokens] : undefined;
  }
  if (shell === 'cmd') {
    if (/[%!^*?]/.test(command)) return;
    return literalPipelines(command, shell)?.flat();
  }
  return parseScriptPlainCommands(command);
}

function commandGrant(
  policy: SessionPolicy,
  input: CommandInput,
  words: string[],
  fingerprint?: string,
): ApprovalGrant | undefined {
  const { command } = input;
  const [program, ...args] = words;
  if (
    !program ||
    !/^[a-z][\w.-]*$/i.test(program) ||
    command.length > 160 ||
    !/^[\w./: -]+$/.test(command)
  )
    return;
  if (
    !(fingerprint && /^(?:node|nodejs|python|python3|tsx|ts-node)$/i.test(program)) &&
    !/^(?:pnpm|npm|yarn|bun|cargo|go|make|cmake|dotnet|gradle|mvn|pytest|ruff|uv|tsc|vitest|eslint|prettier|git|mkdir|touch|copy|cp|echo|ls|cat|type|dir|rg|grep|head|tail|wc)$/i.test(
      program,
    )
  )
    return;
  if (
    args.some(
      (arg) =>
        arg.includes('..') || arg.includes('://') || sensitivePath(arg) || /[\w-]{32,}/.test(arg),
    )
  )
    return;
  return exactCommandGrant(policy, input, fingerprint);
}

function exactCommandGrant(
  policy: SessionPolicy,
  input: CommandInput,
  fingerprint?: string,
): ApprovalGrant {
  const { command, shell, background } = input;
  const remote = policy.directories[0]?.remote;
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        remote ? [remote.host, remote.port, remote.keyPath] : 'local',
        policy.cwd,
        shell,
        policy.sandbox,
        background,
        command,
        fingerprint,
      ]),
    )
    .digest('hex');
  const location = remote
    ? [remote.host, remote.port].filter(Boolean).join(':') + ' · ' + policy.cwd
    : policy.cwd;
  return {
    keys: ['command:' + key],
    label: t(background ? 'core.permission_background_command' : 'core.permission_exact_command', {
      value0: command,
      value1: [shell, location, fingerprint?.slice(0, 8)].filter(Boolean).join(' · '),
    }),
  };
}

export function commandPermission(policy: SessionPolicy, input: CommandInput): CommandDecision {
  return inspectCommand(policy, input, false);
}

function inspectCommand(
  policy: SessionPolicy,
  input: CommandInput,
  insideTask: boolean,
): CommandDecision {
  const { command, background, readOnly, escalation } = input;
  const shell = input.shell === 'sh' ? 'bash' : input.shell;
  const root = policy.directories[0]!;
  if (readOnly) {
    const reads =
      !background &&
      !escalation &&
      (vcsReadCommands(command, 'bash', root) ?? vcsReadCommands(command, 'cmd', root));
    return reads
      ? { decision: 'allow', reads }
      : {
          decision: 'deny',
          error:
            'Code review is read-only: command only runs read-only git or gh queries in the foreground. Use read, ls, find, or grep to inspect files.',
        };
  }
  const plan = policy.mode === 'plan';
  const full = policy.mode === 'full';
  const plain = plainCommands(command, shell);
  const pipeline = shell === 'powershell' ? pipelineEffects(command) : undefined;
  if (!escalation && !sensitiveValue(command)) {
    const reads =
      !background && plain && vcsReadCommands(command, shell === 'bash' ? 'bash' : 'cmd', root);
    if (reads && reads.every(({ program, args }) => program === 'git' && !args.some(sensitivePath)))
      return { decision: 'allow', reads };
    if (pipeline?.inspected && pipeline.paths.every((intent) => !pathRisk(intent, policy)))
      return { decision: 'allow' };
    if (plain?.length && plain.every((tokens) => verifiedRead(tokens, shell, policy)))
      return { decision: 'allow' };
  }

  if (!escalation && !background && inspectFromDirectory(command, shell, policy))
    return { decision: 'allow' };
  const surface = shell === 'bash' ? stripDataHeredocBodies(command) : command;
  const segments = new Set([surface, ...splitCommand(surface)]);
  let reason: string | undefined;
  let uncertain = false;
  let mutation = false;
  const analysis = effects();
  if (pipeline) combine(analysis, pipeline);
  if (shell !== 'bash') combine(analysis, windowsRedirections(surface, shell));
  const nativePaths: PathCapabilityIntent[] = [];
  for (const part of segments) {
    const candidates = new Set(unwrapCommandWrappers(part));
    if (shell === 'bash')
      for (const inner of unwrapBashCommandWrappers(part)) candidates.add(inner);
    for (const candidate of candidates) {
      const checked = getShellPermissionCheckSurface(candidate);
      const hit = matchHardBlockedBash(checked);
      if (hit?.blocked)
        return {
          decision: 'deny',
          error:
            hit.description +
            '. Do not retry this operation. Choose a scoped, non-destructive alternative.',
        };
      const heredoc = commandHasExecutedHeredocBody(candidate) ? candidate : undefined;
      const commands = commandSegments(candidate, shell);
      for (const [name, ...args] of commands) {
        const executable =
          name
            ?.split(/[\\/]/)
            .at(-1)
            ?.replace(/\.exe$/i, '') ?? '';
        const service = serviceEffect(executable, args);
        const parsed = commandEffects(executable, args, shell);
        if (service === 'private') reason = t('core.permission_data');
        else if (service === 'access' || service === 'execute')
          reason ??= t('core.permission_execution');
        else if (service === 'publish') reason ??= t('core.permission_effect');
        else if (service === 'delete') reason ??= t('core.permission_delete');
        else if (service === 'write') reason ??= t('core.permission_scope');
        if (
          service === 'private' ||
          service === 'access' ||
          service === 'execute' ||
          service === 'publish' ||
          service === 'delete' ||
          service === 'write'
        ) {
          uncertain = true;
          mutation = true;
        }
        if (service === 'inspect' && !analysis.consequences.size) uncertain = false;
        if (parsed) combine(analysis, parsed);
        const native =
          shell === 'bash' ? undefined : nativeEffects(candidate, shell, executable, args);
        if (
          destructive.test(executable) ||
          native?.effect === 'delete' ||
          parsed?.consequences.has('delete')
        ) {
          if (
            [...(native?.paths ?? []), ...(parsed?.paths ?? [])].some(
              ({ action, path }) => action === 'delete' && deletesRoot(path, policy),
            ) ||
            (destructive.test(executable) &&
              !native &&
              args.some((target) => deletesRoot(target, policy)))
          )
            return {
              decision: 'deny',
              error:
                'Refusing to delete a filesystem, home or workspace root. Select the individual generated files instead.',
            };
          mutation = true;
          reason = t('core.permission_delete');
        }
        if (full) continue;
        if (native) {
          if (!parsed) nativePaths.push(...native.paths);
          mutation = true;
          if (native.effect === 'privilege' || native.effect === 'system')
            reason ??= t('core.permission_execution');
        }
        if (
          (/^rg$/i.test(executable) && args.some((arg) => /^--pre(?:=|$)/.test(arg))) ||
          (/^find$/i.test(executable) && args.some((arg) => /^-(?:exec|ok)(?:dir)?$/.test(arg)))
        ) {
          mutation = true;
          reason ??= t('core.permission_execution');
        }
        const inline = inlineEffect(executable, args, heredoc);
        if (inline) {
          uncertain = true;
          if (inline !== 'script' && inline !== 'data') mutation = true;
          if (inline === 'data' || inline === 'transfer') reason = t('core.permission_data');
          if (inline === 'execute') reason ??= t('core.permission_execution');
          if (inline === 'delete') reason ??= t('core.permission_delete');
        }
        const network = commandNetworkRisk(executable, args);
        if (network) {
          uncertain = true;
          if (network === 'credential' || network === 'upload') reason = t('core.permission_data');
          if (network === 'private') reason ??= t('core.permission_private_network');
          if (network === 'remote') reason ??= t('core.permission_execution');
          if (network === 'upload' || network === 'remote') mutation = true;
        }
        const effect = service ? undefined : repositoryEffect(executable, args);
        if (effect && effect !== 'inspect') {
          if (effect !== 'network') mutation = true;
          if (effect !== 'script' && effect !== 'write') uncertain = true;
          if (effect === 'credential') reason = t('core.permission_data');
          if (effect === 'execute' || effect === 'privilege')
            reason ??= t('core.permission_execution');
          if (effect === 'delete' || effect === 'rewrite' || effect === 'publish')
            reason ??= t(
              executable.toLowerCase() === 'git' ? 'core.permission_git' : 'core.permission_effect',
            );
        }
      }
      if (full) continue;
      if (hit) reason ??= t('core.permission_effect');
      if (
        matchSecretReadForm(checked) ||
        sensitiveValue(candidate) ||
        hit?.category === 'sensitive-read' ||
        commands.some((words) => words.some(sensitivePath))
      )
        reason = t('core.permission_data');
      if (
        (PIPE_TO_SHELL_PATTERN.test(checked) && !allPipeToShellAreInlineLiteralC(checked)) ||
        unsafeExecution.test(checked) ||
        commandHasShellScriptHeredocBody(candidate)
      )
        reason ??= t('core.permission_execution');
      const danger = checkDangerousPatterns(checked);
      if (danger === 'effect') {
        mutation = true;
        reason ??= t('core.permission_effect');
      }
      if (danger || dynamicShellSyntax(checked) || heredoc) uncertain = true;
    }
  }
  if (full) return { decision: 'allow' };
  for (const effect of analysis.consequences) {
    if (effect !== 'write') uncertain = true;
    if (effect !== 'private' && effect !== 'opaque' && effect !== 'remote') mutation = true;
    if (effect === 'private') reason = t('core.permission_data');
    if (effect === 'publish' || effect === 'remote') reason ??= t('core.permission_effect');
    if (effect === 'execute' || effect === 'access') reason ??= t('core.permission_execution');
    if (effect === 'delete') reason ??= t('core.permission_delete');
    if (effect === 'opaque') reason ??= t('core.permission_scope');
  }
  let outside: string | undefined;
  const changesDirectory =
    commandChangesDirectory(command) ||
    (shell !== 'bash' &&
      /(?:^|[;&|]\s*)(?:chdir|cd|sl|set-location|push-location|pop-location)\s/i.test(command));
  for (const intent of [
    ...nativePaths,
    ...analysis.paths,
    ...(shell === 'bash'
      ? extractBashPathIntents(surface, false, { retainDynamicTargets: true })
      : []),
  ]) {
    const capability = pathCapability(intent, policy);
    const { risk } = capability;
    if (intent.action === 'delete' || intent.action === 'write') {
      mutation = true;
      if (intent.action === 'delete') reason ??= t('core.permission_delete');
      if (risk === 'outside') {
        reason ??= t('core.permission_outside');
        if (
          intent.action === 'write' &&
          capability.escapes &&
          !changesDirectory &&
          splitCommand(surface).length <= 1 &&
          certainOutside(policy, shell, intent.path)
        )
          outside ??= capability.absolute;
      }
    }
    if (risk === 'ambiguous') reason ??= t('core.permission_scope');
    if (risk === 'sensitive') reason = t('core.permission_data');
    if (risk || intent.action === 'execute') uncertain = true;
  }
  if (plan && (mutation || escalation))
    return {
      decision: 'deny',
      error:
        'Plan mode is read-only. Use inspection tools now and submit the plan before making changes.',
    };
  if (escalation) return { decision: 'ask', reason };
  if (outside) return { decision: 'outside', target: outside };
  if (detectSlowCommand(command)) reason ??= t('core.permission_broad_search');
  if (reason || plan) return { decision: 'ask', reason: reason ?? t('core.permission_plan') };
  const words = plain?.length === 1 && !changesDirectory ? plain[0] : undefined;
  const definition = !insideTask && words ? taskDefinition(policy, words) : undefined;
  if (definition && definition !== 'unresolved') {
    if (definition.affectedFile)
      return {
        decision: 'ask',
        reason: t('core.permission_script_effect'),
        projectScript: definition.affectedFile,
      };
    for (const script of definition.scripts) {
      const checked = inspectCommand(
        policy,
        {
          command: script,
          shell: process.platform === 'win32' ? 'cmd' : 'sh',
          readOnly: false,
          background,
        },
        true,
      );
      if (checked.decision === 'deny') return checked;
      if (checked.decision === 'outside' || (checked.decision === 'ask' && checked.reason))
        return {
          decision: 'ask',
          reason: t('core.permission_script_effect'),
          projectScript: script,
        };
    }
  }
  let grant: ApprovalGrant | undefined;
  if (
    !insideTask &&
    !changesDirectory &&
    plain &&
    plain.length > 1 &&
    plain.length <= 8 &&
    /^[\w./: -]+(?:&&[\w./: -]+)+$/.test(command)
  ) {
    const keys: string[] = [];
    let reusable = !uncertain && !background && command.length <= 320;
    for (const part of command.split('&&')) {
      const checked = inspectCommand(policy, { ...input, command: part.trim() }, false);
      if (checked.decision === 'deny') return checked;
      if (checked.decision === 'outside')
        return { decision: 'ask', reason: t('core.permission_outside') };
      if (checked.decision === 'allow') {
        if (checked.reads) reusable = false;
        continue;
      }
      if (checked.reason) return checked;
      if (!checked.grant) reusable = false;
      else keys.push(...checked.grant.keys);
    }
    if (reusable && keys.length) {
      const fingerprint = createHash('sha256').update(JSON.stringify(keys)).digest('hex');
      grant = { ...exactCommandGrant(policy, input, fingerprint), componentKeys: keys };
    }
  } else if (!uncertain && !insideTask && words && definition !== 'unresolved') {
    grant = commandGrant(policy, input, words, definition?.fingerprint);
  }
  if (policy.mode === 'approval') return { decision: 'ask', grant };
  return {
    decision: 'ask',
    grant,
    review: {
      command,
      shell: input.shell,
      background,
      remote: Boolean(root.remote),
      sandbox: policy.sandbox,
    },
  };
}
