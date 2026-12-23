import type { z } from 'zod';

type Location = readonly (string | number)[];

export class HookDocumentError extends Error {
  constructor(
    readonly code: string,
    readonly line: number,
    readonly column: number,
  ) {
    super(code + ' · ' + line + ':' + column);
  }
}

function displayPath(path: Location) {
  let label = '';
  for (const item of path) {
    if (typeof item === 'number') label += '[' + item + ']';
    else label += (label ? '.' : '') + item;
  }
  return label;
}

function point(text: string, index: number) {
  const prefix = text.slice(0, index);
  const line = prefix.split(/\r\n|\r|\n/).length;
  const column = index - Math.max(prefix.lastIndexOf('\r'), prefix.lastIndexOf('\n'));
  return { line, column };
}

function syntaxPosition(text: string, error: unknown) {
  if (!(error instanceof SyntaxError)) throw error;
  const line = error.message.match(/line (\d+) column (\d+)/i);
  if (line) return { line: Number(line[1]), column: Number(line[2]) };
  const offset = error.message.match(/position (\d+)/i);
  return point(text, offset ? Number(offset[1]) : text.length);
}

interface Container {
  path: (string | number)[];
  next: number;
  keys?: Set<string>;
  property?: string;
}

function consume(parent: Container | undefined) {
  if (!parent) return [];
  if (!parent.keys) return [...parent.path, parent.next++];
  const key = parent.property!;
  parent.property = undefined;
  return [...parent.path, key];
}

export class HookSource {
  readonly value: unknown;
  private readonly offsets = new Map<string, number>();
  private readonly lines = [0];

  constructor(private readonly text: string) {
    try {
      this.value = JSON.parse(text);
    } catch (error) {
      const { line, column } = syntaxPosition(text, error);
      throw new HookDocumentError('HOOK_INVALID_JSON', line, column);
    }
    for (const match of text.matchAll(/\r\n|\r|\n/g))
      this.lines.push(match.index + match[0].length);
    const stack: Container[] = [];
    const tokens = /"(?:[^"\\]|\\.)*"|[{}[\]]|[^\s,:{}[\]"]+/g;
    for (const token of text.matchAll(tokens)) {
      const part = token[0];
      const parent = stack.at(-1);
      if (part === ']' || part === '}') {
        stack.pop();
        continue;
      }
      if (parent?.keys && parent.property === undefined) {
        const name: string = JSON.parse(part);
        if (parent.keys.has(name)) {
          const { line, column } = this.position(token.index);
          throw new HookDocumentError('HOOK_DUPLICATE_KEY', line, column);
        }
        parent.keys.add(name);
        parent.property = name;
        continue;
      }
      const path = consume(parent);
      if (path.length > 16) {
        const { line, column } = this.position(token.index);
        throw new HookDocumentError('HOOK_DOCUMENT_DEPTH', line, column);
      }
      this.offsets.set(JSON.stringify(path), token.index);
      if (part === '{' || part === '[') {
        stack.push({ path, next: 0, ...(part === '{' && { keys: new Set<string>() }) });
      }
    }
  }

  private position(index: number) {
    let left = 0;
    let right = this.lines.length;
    while (right - left > 1) {
      const mid = (left + right) >>> 1;
      if (this.lines[mid]! > index) right = mid;
      else left = mid;
    }
    return { line: left + 1, column: index - this.lines[left]! + 1 };
  }

  format(code: string, path: Location) {
    let remaining = path;
    let offset = this.offsets.get(JSON.stringify(remaining));
    while (offset === undefined && remaining.length) {
      remaining = remaining.slice(0, -1);
      offset = this.offsets.get(JSON.stringify(remaining));
    }
    const { line, column } = this.position(offset ?? 0);
    return [code, displayPath(path), line + ':' + column].filter(Boolean).join(' · ');
  }
}

export function issuePath(error: z.ZodError) {
  const issue = error.issues[0];
  if (!issue) return [];
  const path = issue.path.filter((key) => typeof key !== 'symbol');
  if (issue.code === 'unrecognized_keys' && issue.keys.length) path.push(issue.keys[0]!);
  return path;
}

export function hookIssue(code: string, path: Location, source?: HookSource, error?: z.ZodError) {
  const fields = error ? [...path, ...issuePath(error)] : path;
  return source?.format(code, fields) ?? [code, displayPath(fields)].filter(Boolean).join(' · ');
}
