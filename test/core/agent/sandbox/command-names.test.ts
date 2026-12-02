import { expect, it } from 'vitest';
import { readOnlyCommand } from '../../../../src/core/agent/sandbox/command-names';

it('只读命令仅在不写入、不执行、不越出工作目录时免审批', () => {
  for (const command of [
    'ls -la',
    'grep -rn "TODO" src | head -n 20',
    'find . -name "*.ts" -type f 2>/dev/null | sort | uniq -c',
    'cat package.json && wc -l src/*.ts',
    "grep -c '$HOME' notes.md 2>&1",
  ])
    expect(readOnlyCommand(command, 'bash', [])).toBe(true);
  expect(readOnlyCommand('cat /share/a.txt | head', 'bash', ['/privacy', '/share'])).toBe(true);
  expect(readOnlyCommand('dir /b src & findstr /s "x" *.ts 2>nul', 'cmd', [])).toBe(true);
  for (const command of [
    'cat ../secret',
    'cat ~/.ssh/id_rsa',
    'cat /etc/passwd',
    'cat .*/id_rsa',
    'grep -f/etc/passwd x',
    'cat "$HOME/.netrc"',
    'ls > out.txt',
    'cat a 2> err.txt',
    'find . -name x -delete',
    'find . -exec cat {} +',
    'find *',
    'sort -o out.txt a',
    'sort --compress-program=sh a',
    'sort -T scratch a',
    'wc --files0-from=list.txt',
    'printf -v PATH . && grep example file.txt',
    'uniq a out.txt',
    'uniq -- a -out.txt',
    'cd .. && ls',
    'ls && touch x',
    'git status',
    'cat /share/a.txt',
  ])
    expect(readOnlyCommand(command, 'bash', [])).toBe(false);
  for (const command of ['type C:\\secret.txt', 'type \\secret.txt', 'type %USERPROFILE%\\x'])
    expect(readOnlyCommand(command, 'cmd', [])).toBe(false);
});
