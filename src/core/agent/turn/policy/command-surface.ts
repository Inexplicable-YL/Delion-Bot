import path from 'node:path';
import { commandSegments, type Shell } from '../../sandbox/command-names';
import { commandEffects, windowsRedirections } from '../../permissions/boundary';
import { consumeBashExecutionPrefix } from '../../permissions/shell/bash-wrapper-unwrap';
import { extractBashPathIntents } from '../../permissions/shell/path-intents';
import { stripDataHeredocBodies } from '../../permissions/shell/bash-safety-scan';
import { pipelineEffects } from '../../permissions/operands/powershell';
import { nativeEffects } from '../../permissions/shell/native-effects';
import { scriptEffects } from './script-effects';
export type ScriptLanguage = Shell | 'javascript' | 'python' | 'ruby';
export interface FileInput {
  file: string;
  language?: ScriptLanguage;
  cwd: string;
  module?: boolean;
}
export interface ShellInput {
  source: string;
  shell: Shell;
  cwd: string;
}
export interface PathEffect {
  action: 'write' | 'delete';
  path: string;
  cwd: string;
}
export interface CommandSurface {
  target: (intent: PathEffect) => void;
  script: (input: FileInput) => void;
  command: (input: ShellInput) => void;
  task: (words: string[], cwd: string) => void;
}
export function languageFor(file: string): ScriptLanguage | undefined {
  if (/\.[cm]?[jt]sx?$/i.test(file)) return 'javascript';
  if (/\.pyw?$/i.test(file)) return 'python';
  if (/\.rb$/i.test(file)) return 'ruby';
  if (/\.(?:sh|bash|zsh)$/i.test(file)) return 'bash';
  if (/\.ps1$/i.test(file)) return 'powershell';
  if (/\.(?:bat|cmd)$/i.test(file)) return 'cmd';
}
function engine(name: string): ScriptLanguage | undefined {
  if (/^(?:node|nodejs|tsx|ts-node|bun|deno)$/.test(name)) return 'javascript';
  if (/^(?:py|python[\d.]*)$/.test(name)) return 'python';
  if (name === 'ruby') return 'ruby';
  if (/^(?:ba|z|da|k)?sh$/.test(name)) return 'bash';
  if (/^(?:pwsh|powershell)$/.test(name)) return 'powershell';
  if (name === 'cmd') return 'cmd';
}
function nestedShell(language: ScriptLanguage): language is Shell {
  return language === 'bash' || language === 'powershell' || language === 'cmd';
}
export function inspectBody(
  source: string,
  language: ScriptLanguage,
  cwd: string,
  filename: string,
  surface: CommandSurface,
) {
  if (nestedShell(language)) {
    surface.command({ source, shell: language, cwd });
    return;
  }
  for (const effect of scriptEffects(source, language === 'python' ? 'script.py' : filename)) {
    if (effect.kind === 'module') {
      if (filename)
        surface.script({
          file: path.resolve(path.dirname(filename), effect.value),
          cwd,
          module: true,
        });
      else surface.script({ file: effect.value, cwd, module: true });
    } else if (effect.kind === 'command')
      surface.command({
        source: effect.value,
        shell: process.platform === 'win32' ? 'cmd' : 'bash',
        cwd,
      });
    else surface.target({ path: effect.value, action: effect.kind, cwd });
  }
}
function interpreter(
  name: string,
  language: ScriptLanguage,
  args: string[],
  cwd: string,
  surface: CommandSurface,
) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    const next = args[index + 1];
    if (arg === '--' && next) {
      surface.script({ file: next, language, cwd });
      return;
    }
    if (language === 'cmd' && /^\/[ck]$/i.test(arg)) {
      if (next) surface.command({ source: args.slice(index + 1).join(' '), shell: 'cmd', cwd });
      return;
    }
    if (language === 'powershell') {
      if (/^-f(?:ile)?$/i.test(arg) && next) {
        surface.script({ file: next, language, cwd });
        return;
      }
      if (/^-(?:c|command)$/i.test(arg)) {
        if (next)
          surface.command({ source: args.slice(index + 1).join(' '), shell: 'powershell', cwd });
        return;
      }
      if (/^-executionpolicy$|^-w(?:indowstyle)?$/i.test(arg)) {
        index++;
        continue;
      }
    }
    if (language === 'javascript') {
      if (/^(?:-r|--require|--import|--loader)$/.test(arg) && next) {
        if (/^(?:\.|[a-z]:|\/)/i.test(next))
          surface.script({ file: next, language, cwd, module: true });
        index++;
        continue;
      }
      if (/^--(?:eval|print)=/.test(arg)) {
        inspectBody(arg.slice(arg.indexOf('=') + 1), language, cwd, '', surface);
        return;
      }
      if (/^(?:deno|bun)$/.test(name) && arg === 'run') continue;
    }
    if (language === 'python' && arg === '-m') return;
    const inline =
      language === 'bash'
        ? /^-[a-z]*c[a-z]*$/i.test(arg)
        : language === 'python'
          ? arg === '-c'
          : /^(?:-e|-p|--eval|--print)$/.test(arg);
    if (inline) {
      if (next) inspectBody(next, language, cwd, '', surface);
      return;
    }
    if (arg.startsWith('-') || (language === 'cmd' && arg.startsWith('/'))) continue;
    surface.script({ file: arg, language, cwd });
    return;
  }
}
export function scanCommand(input: ShellInput, surface: CommandSurface) {
  const { shell } = input;
  let cwd = input.cwd;
  const text = shell === 'bash' ? stripDataHeredocBodies(input.source) : input.source;
  const add = (intents: readonly { action: string; path: string }[]) => {
    for (const intent of intents)
      if (intent.action === 'write' || intent.action === 'delete')
        surface.target({ action: intent.action, path: intent.path, cwd });
  };
  if (shell === 'bash') add(extractBashPathIntents(text, process.platform === 'win32'));
  else add(windowsRedirections(text, shell).paths);
  if (shell === 'powershell') {
    const pipeline = pipelineEffects(text);
    if (pipeline) add(pipeline.paths);
  }
  const stack: string[] = [];
  for (const words of commandSegments(text, shell)) {
    const offset = shell === 'bash' ? consumeBashExecutionPrefix(words) : 0;
    const [program, ...args] = words.slice(offset);
    if (!program) continue;
    const name = path.win32
      .basename(program)
      .replace(/\.exe$/i, '')
      .toLowerCase();
    if (/^(?:cd|chdir|set-location|sl|pushd|push-location)$/.test(name)) {
      const dir = args.find((arg) => !/^(-(?:literal)?path|--|\/d)$/i.test(arg));
      if (dir && !/[\x60$%*?]/.test(dir)) {
        if (name.startsWith('push')) stack.push(cwd);
        cwd = path.resolve(cwd, dir);
      }
      continue;
    }
    if (name === 'popd' || name === 'pop-location') {
      cwd = stack.pop() ?? input.cwd;
      continue;
    }
    const effects = commandEffects(name, args, shell);
    if (effects) add(effects.paths);
    if (shell !== 'bash') {
      const extra = nativeEffects(text, shell, name, args);
      if (extra) add(extra.paths);
    }
    const language = engine(name);
    if (language) interpreter(name, language, args, cwd, surface);
    else if (languageFor(program) || /^[.][.]*[\\/]/.test(program))
      surface.script({ file: program, cwd });
    else if ((name === 'source' || name === '.') && args[0])
      surface.script({ file: args[0], cwd, language: shell });
    else surface.task(words.slice(offset), cwd);
  }
}
