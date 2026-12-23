import { expect, it } from 'vitest';
import {
  exportHookCommands,
  importedRules,
  planHookImport,
  scopedHookSettings,
} from '../../../src/core/protocol/hook-transfer';
function importHookRules(text: string, windows: boolean) {
  return importedRules(planHookImport(text, { windows }), true);
}

it('imports grouped commands as disabled rules without dropping the tool condition', () => {
  const source = JSON.stringify({
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash|Edit',
          hooks: [
            {
              type: 'command',
              command: 'check',
              commandWindows: 'check.exe',
              condition: 'Bash(git *)',
              args: ['--check'],
            },
          ],
        },
      ],
    },
  });
  const rules = importHookRules(source, true);
  expect(rules).toMatchObject([
    {
      enabled: false,
      event: 'PreToolUse',
      matcher: 'Bash',
      condition: 'git *',
      shell: 'exec',
      value: 'check.exe',
    },
  ]);
  const restored = importHookRules(
    JSON.stringify({ enabled: true, rules: [{ ...rules[0], enabled: true }] }),
    true,
  );
  expect(restored[0]?.enabled).toBe(false);
  expect(restored[0]?.id).not.toBe(rules[0]?.id);
  expect(importHookRules(source.replace('Bash|Edit', '^Bash$'), true)[0]?.matcher).toBe('Bash');
  expect(() => importHookRules(source.replace('Bash|Edit', '(Bash+)+'), true)).toThrow();
});

it('extracts grouped commands from external settings without importing unrelated preferences', () => {
  const text = JSON.stringify({
    model: 'unrelated',
    hooks: { PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'check' }] }] },
  });
  const target = { scope: 'project' as const, projectId: 'p' };
  const options = { windows: false, format: 'claude' as const, target };
  const initial = planHookImport(text, options);
  const rules = importedRules(initial, false);
  expect(rules[0]).toMatchObject({
    scope: 'project',
    projectId: 'p',
    enabled: false,
    format: 'claude',
  });
  const output = exportHookCommands({ enabled: true, rules }, target);
  expect(output.count).toBe(1);
  const repeated = planHookImport(output.text, { ...options, existing: rules });
  expect(importedRules(repeated, false)).toEqual([]);
  expect(importedRules(repeated, true)[0]).toMatchObject({
    matcher: 'Write',
    value: 'check',
    enabled: false,
  });
});

it('exports only the selected project and skips existing file commands without reducing settings capacity', () => {
  const target = { scope: 'project' as const, projectId: 'work' };
  const fileRules = importedRules(
    planHookImport(
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'check' }] }] } }),
      { windows: false, target },
    ),
    true,
  );
  const rule = fileRules[0]!;
  const settings = {
    enabled: true,
    rules: [
      { ...rule, id: crypto.randomUUID(), value: 'other', projectId: 'other' },
      { ...rule, id: crypto.randomUUID(), value: 'local' },
    ],
  };
  const exported = scopedHookSettings(settings, target, fileRules);
  expect(exported.rules.map((item) => item.value)).toEqual(['local', 'check']);
  const plan = planHookImport(JSON.stringify(exported), { windows: false, fileRules });
  expect(plan.remaining).toBe(128);
  expect(importedRules(plan, false)).toMatchObject([{ value: 'local', enabled: false }]);
});

it('remaps native rules before duplicate detection and restores scopes only when requested', () => {
  const commands = JSON.stringify({
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'check' }] }] },
  });
  const [global] = importHookRules(commands, false);
  const source = JSON.stringify({ enabled: true, rules: [{ ...global, enabled: true }] });
  const target = { scope: 'project' as const, projectId: 'work' };
  const project = importedRules(
    planHookImport(source, { windows: false, target, existing: [global!] }),
    false,
  );
  expect(project).toMatchObject([{ ...target, enabled: false }]);
  const repeated = planHookImport(source, { windows: false, target, existing: project });
  expect(importedRules(repeated, false)).toEqual([]);
  const backup = JSON.stringify({ enabled: true, rules: project });
  const [chat] = importedRules(
    planHookImport(backup, { windows: false, target: { scope: 'chat' } }),
    false,
  );
  expect(chat?.scope).toBe('chat');
  expect(chat?.projectId).toBeUndefined();
  const original = { windows: false, target: 'original' as const };
  expect(importedRules(planHookImport(backup, original), false)).toMatchObject([target]);
  expect(() => planHookImport(commands, original)).toThrow('HOOK_SCOPE_REQUIRED');
});
