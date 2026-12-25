import { firstArguments, literal, stringValue, whitespace } from '../../permissions/script-risk';
export type ScriptEffect = { kind: 'write' | 'delete' | 'module' | 'command'; value: string };
const writes =
  /^(?:(?:write|append)(?:File|TextFile|Json)|output(?:File|Json)|ensure(?:File|Dir)|mkdir|mkdtemp|createWriteStream|makedirs|write_text|write_bytes|file_put_contents|touch|truncate|chmod|chown|symlink|link)(?:Sync)?$/;
const removals = /^(?:unlink|rm|rmdir|remove|removedirs|rmtree|emptyDir|rimraf)(?:Sync)?$/;
const copy =
  /^(?:copy|copyFile|copyfile|copy2|copytree|copy_file|cp|symlink|link|hardlink)(?:Sync)?$/;
const moves = /^(?:rename|move|replace)(?:Sync)?$/;
const children = /^(?:exec|system|popen)(?:Sync)?$/;
const modules = /^(?:require|import)$/;
function* operation(name: string, args: string[]): Generator<ScriptEffect> {
  const [first, second] = args;
  if (!first) return;
  if (removals.test(name) || moves.test(name)) yield { kind: 'delete', value: first };
  if (copy.test(name) || moves.test(name)) {
    if (second) yield { kind: 'write', value: second };
    return;
  }
  if (
    writes.test(name) ||
    (/^(?:open|openSync|fopen)$/.test(name) && second && /[wax+]/.test(second))
  )
    yield { kind: 'write', value: first };
  if (modules.test(name) && first.startsWith('.')) yield { kind: 'module', value: first };
  if (children.test(name)) yield { kind: 'command', value: first };
}
function* pathReceiver(source: string, offset: number, path: string): Generator<ScriptEffect> {
  const match =
    /^\s*\.\s*(write_text|write_bytes|open|touch|mkdir|unlink|rmdir|rename|replace)\s*\(/.exec(
      source.slice(offset, offset + 128),
    );
  if (!match) return;
  const method = match[1]!;
  if (method === 'open') {
    const mode = stringValue(source, whitespace(source, offset + match[0].length));
    if (mode && /[wax+]/.test(mode.text)) yield { kind: 'write', value: path };
    return;
  }
  if (method === 'rename' || method === 'replace') {
    const target = stringValue(source, whitespace(source, offset + match[0].length));
    if (target && !target.dynamic) yield { kind: 'write', value: target.text };
  }
  yield {
    kind: /^(?:unlink|rmdir|rename|replace)$/.test(method) ? 'delete' : 'write',
    value: path,
  };
}
export function* scriptEffects(source: string, filename: string): Generator<ScriptEffect> {
  const python = /\.pyw?$/i.test(filename);
  const bindings = new Map<string, string>();
  const identifier = /[A-Za-z_$][\w$]*/y;
  for (let position = 0; position < source.length;) {
    if ((python && source[position] === '#') || (!python && source.startsWith('//', position))) {
      const end = source.indexOf('\n', position);
      if (end < 0) return;
      position = end + 1;
      continue;
    }
    if (!python && source.startsWith('/*', position)) {
      const end = source.indexOf('*/', position + 2);
      if (end < 0) return;
      position = end + 2;
      continue;
    }
    const quoted = stringValue(source, position);
    if (quoted) {
      position = quoted.end;
      continue;
    }
    identifier.lastIndex = position;
    const token = identifier.exec(source);
    if (!token) {
      position++;
      continue;
    }
    const name = token[0];
    position = identifier.lastIndex;
    const next = whitespace(source, position);
    if (source[next] === '=' && source[next + 1] !== '=') {
      const value = literal(source, next + 1, bindings);
      if (
        value &&
        !value.dynamic &&
        value.text.length <= 4096 &&
        bindings.size < 512 &&
        /^[ \t]*(?:[;,\r\n]|$)/.test(source.slice(value.end, value.end + 80))
      )
        bindings.set(name, value.text);
      else bindings.delete(name);
      continue;
    }
    if ((name === 'from' || name === 'import') && !python) {
      const path = stringValue(source, next);
      if (path?.text.startsWith('.')) yield { kind: 'module', value: path.text };
    }
    if (python) {
      const receiver = bindings.get(name);
      if (receiver) yield* pathReceiver(source, position, receiver);
      if (name === 'Path') {
        const path = literal(source, token.index, bindings);
        if (path && !path.dynamic) yield* pathReceiver(source, path.end, path.text);
      }
    }
    if (source[next] !== '(') continue;
    if (
      !writes.test(name) &&
      !removals.test(name) &&
      !moves.test(name) &&
      !copy.test(name) &&
      !children.test(name) &&
      !modules.test(name) &&
      !/^f?open(?:Sync)?$/.test(name)
    )
      continue;
    yield* operation(name, firstArguments(source, next + 1, bindings));
  }
}
