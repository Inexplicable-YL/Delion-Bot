import { permissionGates } from '../sandbox/permission-gates';

export function reviewToolBlock(toolName: string) {
  if (permissionGates.reviewTool(toolName) !== 'deny') return undefined;
  return `Code review is read-only: "${toolName}" is unavailable during /代码审查. Use read, ls, find, grep, sandbox_command (read-only git or gh queries only), read_skill, task controls, ask_user, or run_code with read-only tools.`;
}
