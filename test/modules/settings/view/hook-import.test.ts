import { expect, it } from 'vitest';
import { importHookRules } from '../../../../src/modules/settings/view/hook-import';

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
  expect(() => importHookRules(source.replace('Bash|Edit', '^Bash$'), true)).toThrow();
});
