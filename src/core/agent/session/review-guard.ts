const reviewReadOnlyTools = new Set([
  'read',
  'ls',
  'find',
  'grep',
  'read_skill',
  'sandbox_command',
  'run_code',
  'task',
  'task_list',
  'task_output',
  'task_stop',
  'ask_user',
]);

export function reviewToolBlock(toolName: string) {
  if (reviewReadOnlyTools.has(toolName)) return undefined;
  return `Code review is read-only: "${toolName}" is unavailable during /代码审查. Use read, ls, find, grep, sandbox_command (read-only git or gh queries only), read_skill, task controls, ask_user, or run_code with read-only tools.`;
}
