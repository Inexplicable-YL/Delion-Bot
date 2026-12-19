import { shortLabel, excerpt } from '../text-navigation';
import { codeLines, type CodeLine, type Language } from './source-lines';
import { collectPage, includesQuery, type PageOptions } from './page';

interface Declaration {
  name: string;
  kind: string;
  exported?: boolean;
}

interface SymbolRange extends Declaration {
  line: number;
  offset: number;
  end: number;
  lastLine: number;
  parent?: number;
  signature: string;
}

function javascript(line: CodeLine): Declaration | undefined {
  const prefix =
    /^(export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\b\s*\*?|class\b|interface\b|type\b|enum\b|namespace\b|const\b|let\b|var\b)\s*([\p{L}_$][\p{L}\p{N}_$]*)/u.exec(
      line.code,
    );
  if (prefix) {
    const kind = prefix[2]!.trim();
    if (
      line.depth &&
      (kind === 'const' || kind === 'let' || kind === 'var') &&
      !line.code.includes('=>')
    )
      return;
    const arrow = (kind === 'const' || kind === 'let') && line.code.includes('=>');
    return { kind: arrow ? 'function' : kind, name: prefix[3]!, exported: !!prefix[1] };
  }
  if (!line.depth) return;
  const method =
    /^(?:(?:public|private|protected|static|abstract|override|async|get|set|readonly)\s+)*\*?(#?[\p{L}_$][\p{L}\p{N}_$]*)\s*(?:<[^>]+>)?\s*\(/u.exec(
      line.code,
    );
  if (!method || /^(?:if|for|while|switch|catch|return|super|throw|new)$/.test(method[1]!)) return;
  if (!line.code.includes('{') && !line.code.endsWith('(') && !line.code.includes('):')) return;
  return { kind: 'method', name: method[1]! };
}

function go(code: string): Declaration | undefined {
  const head = /^(func|type|var|const)\s+(?:\([^)]*\)\s*)?([\p{L}_][\p{L}\p{N}_]*)/u.exec(code);
  if (!head) return;
  const name = head[2]!;
  return { name, kind: head[1]!, exported: /^\p{Lu}/u.test(name) };
}

function rust(code: string): Declaration | undefined {
  const head =
    /^(pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?(?:async\s+)?(?:const\s+(?=fn))?(fn|enum|struct|trait|mod|const|static|type|impl|macro_rules!)\s*(?:<[^>]+>\s*)?([\p{L}_][\p{L}\p{N}_]*)/u.exec(
      code,
    );
  if (head) return { name: head[3]!, kind: head[2]!, exported: !!head[1] };
}

function typedDeclaration(code: string): Declaration | undefined {
  const head =
    /\b(class|interface|record|trait|struct|enum|union|namespace|object|protocol|func|fun)\s+([\p{L}_][\p{L}\p{N}_]*)/u.exec(
      code,
    );
  if (head) return { name: head[2]!, kind: head[1]! };
  if (!code.includes('(') || code.endsWith(';') || code.startsWith('return ')) return;
  const signature = code.slice(0, code.indexOf('(')).trim();
  if (signature.includes('=') || signature.includes('.') || !signature.includes(' ')) return;
  const name = /([\p{L}_][\p{L}\p{N}_]*)$/u.exec(signature)?.[1];
  if (name) return { name, kind: 'function' };
}

function declaration(line: CodeLine, language: Language) {
  const code = line.code.slice(0, 2048);
  if (!code) return;
  switch (language) {
    case 'python':
    case 'ruby': {
      const head = /^(?:async\s+)?(def|class|module)\s+([\p{L}_][\p{L}\p{N}_.!?]*)/u.exec(code);
      if (head) return { name: head[2]!, kind: head[1]! };
      break;
    }
    case 'go':
      return line.depth ? undefined : go(code);
    case 'rust':
      return rust(code);
    case 'shell': {
      const head = /^(?:function\s+([\w.-]+)|([\w.-]+)\s*\(\s*\))/.exec(code);
      if (head) return { name: head[1] ?? head[2]!, kind: 'function' };
      break;
    }
    case 'native':
    case 'jvm':
      return typedDeclaration(code);
    case 'javascript':
      return javascript(line);
    default:
      return javascript(line) ?? go(code) ?? rust(code) ?? typedDeclaration(code);
  }
}

interface OpenSymbol {
  range: SymbolRange;
  indent: number;
  depth: number;
  opened: boolean;
}

function* ranges(text: string, language: Language) {
  const stack: OpenSymbol[] = [];
  const indented = language === 'python' || language === 'ruby';
  for (const line of codeLines(text, language)) {
    if (!line.code) continue;
    while (stack.length) {
      const parent = stack.at(-1)!;
      if (indented) {
        if (line.indent > parent.indent) break;
      } else if (
        parent.opened ||
        line.indent > parent.indent ||
        line.code.startsWith('{') ||
        line.code.startsWith(')')
      )
        break;
      parent.range.end = line.start;
      parent.range.lastLine = line.number - 1;
      stack.pop();
    }
    const item = declaration(line, language);
    if (item) {
      const parent = stack.at(-1)?.range.line;
      const range: SymbolRange = {
        ...item,
        line: line.number,
        offset: line.start,
        lastLine: line.number,
        end: line.end,
        ...(parent && { parent }),
        signature: shortLabel(line.body.trim(), 384),
      };
      if (stack.length < 128)
        stack.push({
          range,
          depth: line.depth,
          indent: line.indent,
          opened: line.after > line.depth,
        });
      yield range;
    }
    for (const entry of stack) {
      entry.range.lastLine = line.number;
      entry.range.end = line.end;
      if (line.after > entry.depth) entry.opened = true;
    }
    if (indented) continue;
    while (stack.length) {
      const entry = stack.at(-1)!;
      if (line.after > entry.depth) break;
      if (!entry.opened && !line.code.endsWith(';') && !line.code.endsWith('}')) break;
      stack.pop();
    }
  }
}

export function symbolPage(text: string, language: Language, options: PageOptions) {
  function* entries() {
    for (const item of ranges(text, language)) {
      if (item.offset < options.offset || !includesQuery(options.query, item.name, item.signature))
        continue;
      yield {
        position: item.offset,
        value: {
          name: shortLabel(item.name, 160),
          kind: item.kind,
          line: item.line,
          offset: item.offset,
          parent: item.parent,
          exported: item.exported,
          signature: item.signature,
        },
      };
    }
  }
  return {
    heuristic: true,
    language,
    ...collectPage(entries(), options),
  };
}

export function symbolBody(
  text: string,
  language: Language,
  line: number,
  offset: number | undefined,
  budget: number,
) {
  let target: SymbolRange | undefined;
  for (const current of ranges(text, language)) {
    if (current.line === line) target = current;
    else if (current.line > line && !target) break;
  }
  if (!target) throw new Error('Select a declaration line returned by symbols.');
  const start = offset ?? target.offset;
  if (start < target.offset || start >= target.end)
    throw new Error('Offset outside the symbol. Omit offset to restart.');
  return {
    heuristic: true,
    line: target.line,
    lastLine: target.lastLine,
    ...excerpt(text, start, target.end, budget - 96),
  };
}
