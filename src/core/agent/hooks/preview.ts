import { commandStdin } from './stdin';
import { inspectInvocation } from './invocation';
import type { HookSample, HookPreview } from '../../protocol/hook-inspection';
import { hookLocation } from './config-file';
import { TurnHookFiles } from './config';
import { hookSettings } from './settings';
import type { HookDecision, HookInput, Handler } from './events';
import { matchHandler } from './matching';
import { eventBudget, planRules, receives, inScope } from './plan';
import { wireInput } from './wire';
import { blockedOnFailure, diagnostic, interpret } from './dispatch';
import { sampleInput, sampleOutput } from './sample';

type Step = HookPreview['rules'][number];

function stepState(
  handler: Handler,
  draft: boolean,
  matched: boolean,
  blocked: boolean,
  conditional: boolean,
): Step['state'] {
  if (!draft && !handler.enabled) return 'disabled';
  if (blocked) return 'skipped';
  if (!matched) return 'unmatched';
  return conditional ? 'conditional' : 'matched';
}

function verdict(decision: HookDecision) {
  const { permissionChanges, result, ...summary } = decision;
  return JSON.stringify(
    {
      ...summary,
      ...(result && {
        result: result.map((block) =>
          block.type === 'image'
            ? {
                type: block.type,
                mimeType: block.mimeType,
                bytes: Buffer.byteLength(block.data, 'base64'),
              }
            : block,
        ),
      }),
      ...(permissionChanges && {
        updatedPermissions: permissionChanges.flatMap((item) => item.changes),
      }),
    },
    null,
    2,
  );
}

function details(input: HookInput, handler: Handler, sample: HookSample, diagnostics: string[]) {
  const match = matchHandler(handler, input);
  const output = sampleOutput(sample.output);
  try {
    const decision = interpret(handler, input, match, output);
    if (!decision) return;
    if (decision.input && input.tool_input === undefined)
      throw new Error('HOOK_MISSING_TOOL_INPUT');
    return decision;
  } catch (error) {
    const code = diagnostic(error);
    diagnostics.push(code);
    if (blockedOnFailure(handler)) return { block: handler.name + ': ' + code };
  }
}

async function explain(
  handlers: Handler[],
  input: HookInput,
  sample: HookSample,
  diagnostics: string[],
) {
  let blocked = false;
  let conditional = false;
  let draftInput = input;
  let result: HookDecision | undefined;
  const steps: Step[] = [];
  let event = input;
  for (const handler of handlers) {
    const draft = handler.id === sample.rule.id;
    const match = matchHandler(handler, event);
    const state = stepState(handler, draft, match.matched, blocked, conditional);
    steps.push({
      name: handler.name,
      action: handler.action,
      draft,
      format: handler.format ?? 'native',
      source: 'origin' in handler ? handler.origin : 'settings',
      condition: match,
      state,
    });
    if (draft) {
      draftInput = event;
      result = details(event, handler, sample, diagnostics);
    }
    if (state !== 'matched' && state !== 'conditional') continue;
    const decision = draft ? result : interpret(handler, event, match);
    if (!decision) {
      conditional = true;
      continue;
    }
    if (decision.block || decision.halt || decision.defer) blocked = true;
    if (decision.input) event = { ...event, tool_input: decision.input };
  }
  const adapter = wireInput(sample.rule, draftInput);
  const source = await adapter.stdin();
  let stdin = source;
  try {
    stdin = commandStdin(source, draftInput, sample.rule.format ?? 'native');
    if (stdin !== source) diagnostics.push('HOOK_INPUT_TRUNCATED');
  } catch (error) {
    diagnostics.push(diagnostic(error));
  }
  const inputBytes = Buffer.byteLength(stdin);
  return {
    stdin: JSON.stringify(JSON.parse(stdin), null, 2),
    inputBytes,
    match: matchHandler(sample.rule, draftInput),
    rules: steps,
    verdict: result && verdict(result),
  };
}

export async function previewHook(sample: HookSample): Promise<HookPreview> {
  const { rule } = sample;
  const projectId = rule.projectId ?? null;
  const cwd = projectId ? hookLocation(projectId).root : rule.directory || hookLocation(null).root;
  const files = new TurnHookFiles(projectId, cwd);
  const errors = await files.refresh(true);
  const diagnostics = errors.map(({ origin, message }) => origin + ' · ' + message);
  const settings = hookSettings();
  if (!settings.enabled) diagnostics.push('HOOK_SETTINGS_DISABLED');
  if (!inScope(rule, { projectId, cwd })) diagnostics.push('HOOK_DIRECTORY_MISMATCH');
  const handlers = planRules({ projectId, cwd }, settings, files.active(), rule).filter((handler) =>
    receives(handler, rule.event),
  );
  let input: HookInput;
  try {
    input = sampleInput(sample, cwd);
  } catch {
    throw new Error('HOOK_INVALID_SAMPLE');
  }
  const report = await explain(handlers, input, sample, diagnostics);
  let invocation;
  if (rule.action === 'command') {
    try {
      invocation = await inspectInvocation(rule, cwd);
    } catch (error) {
      diagnostics.push(diagnostic(error));
    }
  }
  return {
    ...report,
    invocation,
    event: rule.event,
    cwd,
    budget: eventBudget(
      rule.event,
      handlers.filter((handler) => handler.id === rule.id || handler.enabled),
    ),
    diagnostics,
  };
}
