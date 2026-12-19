import { codeLines, type Language } from './source-lines';
import { collectPage, includesQuery, type PageOptions } from './page';
import { shortLabel } from '../text-navigation';

interface Dependency {
  path: string;
  kind: string;
}

function moduleReference(body: string) {
  return /(?:\bfrom\s*|^\s*import\s*|\b(?:require|import)\s*\(\s*)["'\x60]([^"'\x60]+)["'\x60]/.exec(
    body,
  )?.[1];
}

function firstReference(body: string, language: Language): Dependency | undefined {
  const text = body.trim();
  if (language === 'python' || language === 'unknown') {
    const match = /^(?:from\s+([.\w]+)\s+import|import\s+([\w.]+))/.exec(text);
    if (match) return { path: match[1] ?? match[2]!, kind: 'import' };
  }
  if (language === 'native' || language === 'unknown') {
    const match = /^#\s*(?:include|import)\s*[<"]([^">]+)[>"]/.exec(text);
    if (match) return { path: match[1]!, kind: 'include' };
  }
  if (language === 'rust' || language === 'unknown') {
    const match = /^(?:pub\s+)?(use|mod|extern crate)\s+([^;{]+)/.exec(text);
    if (match) return { path: match[2]!.trim(), kind: match[1]! };
  }
  if (language === 'jvm' || language === 'native') {
    const match = /^(import|using)\s+(?:static\s+)?([\w.*]+)/.exec(text);
    if (match) return { path: match[2]!, kind: match[1]! };
  }
  if (language === 'shell' || language === 'ruby') {
    const match = /^(source|\.|require|require_relative)\s+['"]?([^'";\s]+)/.exec(text);
    if (match) return { path: match[2]!, kind: match[1]! };
  }
  const path = moduleReference(text);
  if (!path) return;
  const kind = text.startsWith('export')
    ? 'reexport'
    : text.includes('require(')
      ? 'require'
      : text.includes('import(')
        ? 'dynamic'
        : 'import';
  return { path, kind };
}

function* dependencies(text: string, language: Language) {
  let imports = false;
  let pending: { line: number; offset: number; kind: string } | undefined;
  for (const row of codeLines(text, language)) {
    const body = row.body.trim().slice(0, 4096);
    if (language === 'go' || language === 'unknown') {
      if (/^import\s*\(/.test(row.code) && language === 'go') {
        imports = true;
        continue;
      }
      if (imports && row.code.startsWith(')')) {
        imports = false;
        continue;
      }
      if (imports || /^import\s+/.test(body)) {
        const path = /^(?:import\s+)?(?:[\w.]+\s+)?["\x60]([^"\x60]+)["\x60]/.exec(body)?.[1];
        if (path) {
          yield { path, line: row.number, offset: row.start, kind: 'import' };
          continue;
        }
      }
    }
    if (!row.code) continue;
    if (pending) {
      const path = moduleReference(body);
      if (path) {
        yield { ...pending, path };
        pending = undefined;
        continue;
      }
      if (body.endsWith(';') || row.number - pending.line > 64) pending = undefined;
    }
    if (
      !/^(?:import\b|export\b|from\b|#|use\b|pub\b|mod\b|using\b|extern\b|source\b|\.\s|require)/.test(
        row.code,
      ) &&
      !/\b(?:require|import)\s*\(/.test(row.code)
    )
      continue;
    const item = firstReference(body, language);
    if (item) {
      yield { ...item, line: row.number, offset: row.start };
      continue;
    }
    if (/^(?:import|export)\s+(?:type\s+)?\{/.test(body) && !body.endsWith(';'))
      pending = {
        line: row.number,
        offset: row.start,
        kind: body.startsWith('export') ? 'reexport' : 'import',
      };
  }
}

export function importsPage(text: string, language: Language, options: PageOptions) {
  function* entries() {
    for (const item of dependencies(text, language)) {
      if (!includesQuery(options.query, item.path, item.kind)) continue;
      yield { position: item.offset, value: { ...item, path: shortLabel(item.path, 384) } };
    }
  }
  return {
    language,
    heuristic: true,
    ...collectPage(entries(), options),
  };
}
