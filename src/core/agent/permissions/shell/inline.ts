import { networkTarget } from '../network';
import { sensitivePath } from '../paths';

const javascript = new Set(['node', 'nodejs', 'bun', 'deno']);
const scripting = new Set(['ruby', 'perl', 'lua', 'php', 'osascript', 'python', 'python3', 'py']);
const destructive =
  /\b(?:rmtree|rmdir|rmdirSync|rm|rmSync|unlink|unlinkSync|remove|removeSync|remove_all|remove_all_files|truncate|truncateSync|ftruncate|ftruncateSync|rm_rf|delete|deleteSync|removeDir|removeFile|removeDirectory)\s*\(/i;
const write =
  /\b(?:writeFile(?:Sync)?|writeTextFile(?:Sync)?|appendFile(?:Sync)?|createWriteStream|rename(?:Sync)?|copyFile(?:Sync)?|mkdir(?:Sync)?|makedirs|copytree|copy2?|move|write_text|write_bytes|touch|replaceFile|file_put_contents)\s*\(/i;
const writeMode = /\b(?:open(?:Sync)?|fopen)\s*\([^,\n]+,\s*(?:mode\s*=\s*)?["'][wax+]/i;
const access =
  /\b(?:chmod(?:Sync)?|chown(?:Sync)?|setuid|setgid|setgroups|setreuid|setregid|seteuid|setegid|impersonate|SetAccessControl)\s*\(/i;
const execute =
  /\b(?:exec(?:Sync|File|FileSync|vp|vpe|ve|v)?|system|popen|spawn(?:Sync)?|eval|execfile|subprocess\.(?:run|call|check_call|check_output)|child_process|compile)\s*\(/i;
const environment =
  /\b(?:os\.environ|process\.env|os\.getenv|Deno\.env|ENV\[|getenv\(|environ\.get|GetEnvironmentVariable\()/i;
const send =
  /\b(?:requests|httpx|client|axios|session|http|https|socket|conn|smtplib)\s*\.\s*(?:post|put|patch|delete|request|send|sendall|sendmail|send_message|connect|write)\s*\(/i;
const postMethod = /['"]?method['"]?\s*[:=]\s*['"](?:POST|PUT|PATCH|DELETE|CONNECT)['"]/i;
const opaque =
  /\b(?:b64decode|fromhex|fromBase64|atob|unhexlify|gunzipSync|decodeURIComponent)\s*\(|\bBuffer\.from\s*\([^,\n]+,\s*['"](?:base64|hex)['"]/;
const fileLiteral = /["']([^"'\r\n]+)["']/g;

function inlineSource(program: string, args: readonly string[]) {
  const python = /^(?:python(?:\d+(?:\.\d+)?)?|py)$/.test(program);
  if (!python && !javascript.has(program) && !scripting.has(program)) return;
  for (const [index, token] of args.entries()) {
    if (token === '--') return;
    if (python) {
      if (token === '-m') return;
      const inline = /^-[a-zA-Z]*c(.*)$/.exec(token);
      if (inline) return inline[1] || args[index + 1];
    } else if (javascript.has(program)) {
      if (token === 'eval' && program !== 'node' && program !== 'nodejs') return args[index + 1];
      if (token === '--eval' || token === '--print') return args[index + 1];
      if (token.startsWith('--eval=') || token.startsWith('--print='))
        return token.slice(token.indexOf('=') + 1);
      const inline = /^-[ip]*[ep](.*)$/.exec(token);
      if (inline) return inline[1] || args[index + 1];
    } else if (token === (program === 'php' ? '-r' : '-e')) return args[index + 1];
  }
}

export function inlineEffect(program: string, args: readonly string[], heredoc?: string) {
  const name = program.toLowerCase();
  const source = heredoc ?? inlineSource(name, args);
  if (!source) return;
  if (environment.test(source)) return 'data';
  for (const [, literal] of source.matchAll(fileLiteral)) {
    if (!literal) continue;
    if (sensitivePath(literal)) return 'data';
    if (/^https?:\/\//i.test(literal)) {
      const url = URL.parse(literal);
      if (!url || networkTarget(url) !== 'public') return 'data';
    }
  }
  if (destructive.test(source)) return 'delete';
  if (access.test(source) || execute.test(source) || opaque.test(source)) return 'execute';
  if (send.test(source) || postMethod.test(source)) return 'transfer';
  if (write.test(source) || writeMode.test(source)) return 'write';
  return 'script';
}
