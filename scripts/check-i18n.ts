import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse } from '@babel/parser';
import type { CallExpression, Node, ObjectExpression, StringLiteral } from '@babel/types';

const root = resolve(import.meta.dirname, '..');
const sourceRoot = join(root, 'src');
const cjk = /[\u3400-\u9fff]/;

function files(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory()
      ? files(path)
      : /\.tsx?$/.test(name) && !name.endsWith('.d.ts')
        ? [path]
        : [];
  });
}

function literal(node: Node | null | undefined): string | null {
  if (!node) return null;
  return node.type === 'StringLiteral' ? (node as StringLiteral).value : null;
}

function readTable(file: string): Record<string, string> {
  const ast = parse(readFileSync(join(sourceRoot, 'core/protocol/i18n', file), 'utf8'), {
    sourceType: 'module',
    plugins: ['typescript'],
  });
  const table: Record<string, string> = {};
  for (const statement of ast.program.body) {
    if (
      statement.type !== 'ExportNamedDeclaration' ||
      statement.declaration?.type !== 'VariableDeclaration'
    )
      continue;
    const declaration = statement.declaration.declarations[0];
    if (!declaration || declaration.id.type !== 'Identifier' || declaration.id.name !== 'messages')
      continue;
    for (const property of (declaration.init as ObjectExpression | null)?.properties ?? []) {
      if (property.type !== 'ObjectProperty') continue;
      const key = literal(property.key as Node);
      const value = literal(property.value as Node);
      if (key !== null && value !== null) table[key] = value;
    }
  }
  return table;
}

const zh = readTable('zh-cn.ts');
const en = readTable('en-us.ts');
const errors: string[] = [];
for (const key of Object.keys(zh)) if (!(key in en)) errors.push(`缺少英文词条：${key}`);
for (const key of Object.keys(en)) if (!(key in zh)) errors.push(`缺少中文词条：${key}`);
for (const [key, value] of Object.entries(en)) {
  if (!value.trim()) errors.push(`英文词条为空：${key}`);
  if (cjk.test(value)) errors.push(`英文词条含中文：${key}`);
  const zhValue = zh[key] ?? '';
  const zhSlots = [...new Set([...zhValue.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort();
  const enSlots = [
    ...new Set([...value.matchAll(/\{(\w+)(?=\s*[,}])/g)].map((match) => match[1])),
  ].sort();
  if (zhSlots.join() !== enSlots.join())
    errors.push(`占位符不一致：${key} (${zhSlots.join(',')} / ${enSlots.join(',')})`);
}

const excluded = [
  /src\/core\/protocol\/i18n\//,
  /src\/core\/agent\/prompt\//,
  /src\/core\/agent\/context\/highlights\//,
];
const uiSource = /^src\/(?:ui|app\/(?:renderer|preload)|modules\/[^/]+\/view)\//;
const modelSource = [
  /^src\/core\/agent\/prompt\//,
  /^src\/core\/agent\/context\/highlights\//,
  /^src\/core\/capabilities\/ask-user\.ts$/,
  /^src\/core\/data\/schema\.ts$/,
];
for (const file of files(sourceRoot)) {
  const normalized = relative(root, file).replaceAll('\\', '/');
  if (modelSource.some((pattern) => pattern.test(normalized))) {
    const text = readFileSync(file, 'utf8');
    if (/from\s+['"][^'"]*i18n['"]/.test(text))
      errors.push(`面向模型的内容不应接入界面 i18n：${normalized}`);
    continue;
  }
  if (!uiSource.test(normalized)) continue;
  const ast = parse(readFileSync(file, 'utf8'), {
    sourceType: 'module',
    plugins: ['typescript', 'jsx'],
  });
  const audit = (node: Node): void => {
    if (
      (node.type === 'StringLiteral' && cjk.test((node as StringLiteral).value)) ||
      (node.type === 'TemplateLiteral' &&
        cjk.test(node.quasis.map((part) => part.value.cooked ?? '').join(''))) ||
      (node.type === 'JSXText' && cjk.test(node.value))
    )
      errors.push(`界面源码含硬编码中文：${normalized}:${node.loc?.start.line}`);
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'start', 'end'].includes(key)) continue;
      if (Array.isArray(value)) {
        for (const child of value)
          if (child && typeof child === 'object' && 'type' in child) audit(child as Node);
      } else if (value && typeof value === 'object' && 'type' in value) audit(value as Node);
    }
  };
  audit(ast.program as unknown as Node);
}
for (const file of files(sourceRoot)) {
  const normalized = relative(root, file).replaceAll('\\', '/');
  if (excluded.some((pattern) => pattern.test(normalized))) continue;
  const text = readFileSync(file, 'utf8');
  if (!/(?:\bt|i18nT|i18nT2)\s*\(/.test(text)) continue;
  const ast = parse(text, { sourceType: 'module', plugins: ['typescript', 'jsx'] });
  function visit(node: Node): void {
    if (node.type === 'CallExpression') {
      const call = node as CallExpression;
      if (
        call.callee.type === 'Identifier' &&
        ['t', 'i18nT', 'i18nT2'].includes(call.callee.name)
      ) {
        const collect = (value: Node | undefined): void => {
          const key = literal(value ?? null);
          if (key && !(key in zh))
            errors.push(`未登记消息 ${key}：${normalized}:${node.loc?.start.line}`);
          if (value?.type === 'ConditionalExpression') {
            collect(value.consequent as Node);
            collect(value.alternate as Node);
          }
        };
        collect(call.arguments[0] as Node | undefined);
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'start', 'end'].includes(key)) continue;
      if (Array.isArray(value)) {
        for (const child of value)
          if (child && typeof child === 'object' && 'type' in child) visit(child as Node);
      } else if (value && typeof value === 'object' && 'type' in value) visit(value as Node);
    }
  }
  visit(ast.program as unknown as Node);
}

if (errors.length) {
  console.error([...new Set(errors)].slice(0, 80).join('\n'));
  process.exit(1);
}
console.log(`i18n check passed: ${Object.keys(zh).length} message IDs in zh-CN and en-US`);
