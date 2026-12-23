import { delivery } from '../rules/delivery';
import { collaboration } from '../rules/collaboration';
import { argument, effects, operand, type Effects } from './effects';

export type ServiceAction =
  'inspect' | 'private' | 'access' | 'write' | 'delete' | 'execute' | 'publish' | 'remote';
export interface Operations extends Readonly<Record<string, ServiceAction | Operations>> {}

const services = { ...delivery, ...collaboration };
const globalValue = new Set([
  '--config',
  '--context',
  '--host',
  '-h',
  '--namespace',
  '-n',
  '--server',
  '--token',
  '--kubeconfig',
  '--user',
  '--as',
  '--as-group',
  '--certificate-authority',
  '--client-certificate',
  '--client-key',
  '--request-timeout',
  '--log-level',
  '--tls',
  '--tlscacert',
  '--tlscert',
  '--tlskey',
  '--identity-token',
  '--repo',
  '-R',
  '--hostname',
  '--jq',
  '--template',
  '--output',
  '-o',
  '--format',
  '-f',
  '--project',
  '--stack',
  '--org',
  '--cwd',
  '--directory',
  '--chdir',
  '--environment',
  '--env',
  '--profile',
  '--region',
  '--zone',
  '--account',
  '--subscription',
  '--tenant',
  '--cluster',
  '--target',
  '--workspace',
  '--var',
  '--var-file',
  '-var',
  '-var-file',
  '--backend-config',
  '--parallelism',
  '--timeout',
  '--project-id',
  '--site',
  '--name',
  '--tag',
  '--label',
  '--sort-by',
  '--selector',
  '-l',
  '--field-selector',
]);

function serviceCommand(args: readonly string[]) {
  const tokens: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    const key = token.split('=', 1)[0]!.toLowerCase();
    if (globalValue.has(key)) {
      if (!token.includes('=') && args[index + 1] !== undefined) index++;
      continue;
    }
    if (token === '--') break;
    if (token.startsWith('-')) return;
    tokens.push(token.toLowerCase());
    if (tokens.length >= 5) break;
  }
  return tokens;
}

export function serviceEffect(program: string, args: readonly string[]) {
  const name = program.toLowerCase();
  if (!Object.hasOwn(services, name)) return;
  const tokens = serviceCommand(args);
  if (!tokens?.length) return 'private' as const;
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name) && tokens[0] === 'publish')
    return 'publish' as const;
  if (
    [
      'npm',
      'pnpm',
      'yarn',
      'bun',
      'cargo',
      'pip',
      'uv',
      'poetry',
      'composer',
      'bundle',
      'gem',
      'dotnet',
    ].includes(name)
  )
    return undefined;
  const table = services[name]!;
  for (let depth = tokens.length; depth > 0; depth--) {
    let value: ServiceAction | Operations | undefined = table;
    for (const part of tokens.slice(0, depth)) {
      if (typeof value === 'string' || !Object.hasOwn(value, part)) {
        value = undefined;
        break;
      }
      value = Reflect.get(value, part) as ServiceAction | Operations;
    }
    if (typeof value !== 'string') continue;
    if (
      ['publish', 'delete', 'access', 'write'].includes(value) &&
      args.some((arg) => /^--dry-run(?:=(?:client|server|none))?$/i.test(arg))
    )
      return 'inspect' as const;
    return value === 'remote' ? ('execute' as const) : value;
  }
  if (tokens[0] === 'help' || tokens[0] === '--help' || tokens[0] === 'version')
    return 'inspect' as const;
  return 'private' as const;
}

export function serviceEffects(program: string, args: readonly string[]) {
  const action = serviceEffect(program, args);
  if (!action) return;
  const result = effects();
  if (action === 'inspect') result.inspected = true;
  else if (action !== 'private') result.consequences.add(action);
  else result.consequences.add('private');
  return result;
}

export function attachmentEffects(program: string, args: readonly string[]): Effects | undefined {
  if (!/^(?:git|gh|glab|docker|kubectl|terraform|pulumi|npm|pnpm|yarn|bun)$/.test(program)) return;
  const result = effects();
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    const option = token.split('=', 1)[0]!.toLowerCase();
    if (
      [
        '-f',
        '--file',
        '--config',
        '--config-file',
        '--template',
        '--from-file',
        '--body-file',
        '--input',
        '--input-file',
        '--key',
        '--cert',
        '--client-key',
        '--client-certificate',
        '--ca-cert',
      ].includes(option)
    ) {
      const value = token.includes('=') ? token.slice(token.indexOf('=') + 1) : args[++index];
      if (value) argument(result, 'read', value);
    }
    if (
      [
        '-o',
        '--output',
        '--output-file',
        '--kubeconfig',
        '--state',
        '--state-out',
        '--backup',
      ].includes(option)
    ) {
      const value = token.includes('=') ? token.slice(token.indexOf('=') + 1) : args[++index];
      if (value) operand(result, 'write', value);
    }
    if ((option === '--output' && program === 'gh') || option === '--body') continue;
  }
  return result;
}
