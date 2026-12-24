import { parse } from '@babel/parser';
import {
  isArrowFunctionExpression,
  isFunction,
  isFunctionDeclaration,
  isIdentifier,
  isStringLiteral,
  traverse,
  type Node,
  type TSType,
} from '@babel/types';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { fingerprintOf, verifyInventory, type Finding } from './baseline-inventory.ts';
import { repositoryFiles } from './repository-files.ts';

const baseline = 'scripts/baselines/source.json';
const tokensSchema = z.array(
  z.object({
    start: z.number(),
    end: z.number(),
    type: z.union([z.string(), z.object({ label: z.string() })]),
  }),
);
const manualMemo = /^(useMemo|useCallback)$/;

function assertionType(type: TSType): 'unknown' | 'any' | undefined {
  if (type.type === 'TSUnknownKeyword') return 'unknown';
  if (type.type === 'TSAnyKeyword') return 'any';
  if (type.type === 'TSParenthesizedType') return assertionType(type.typeAnnotation);
  if (type.type === 'TSUnionType' || type.type === 'TSIntersectionType')
    return type.types.map(assertionType).find((kind) => kind !== undefined);
}

export function sourceFindings(file: string, code: string): Finding[] {
  const script = parse(code, {
    sourceType: 'unambiguous',
    sourceFilename: file,
    plugins: file.endsWith('.tsx') ? ['typescript', 'jsx'] : ['typescript'],
    tokens: true,
  });
  const tokens = tokensSchema.parse(script.tokens).filter(({ type }) => typeof type !== 'string');
  const renderer = /^src\/(?:ui|app\/renderer|modules\/[^/]+\/view)\//.test(file);
  const findings: Finding[] = [];
  const report = (rule: string, node: Node, identity = node) => {
    if (
      node.loc === null ||
      node.loc === undefined ||
      identity.start == null ||
      identity.end == null
    )
      throw new Error(`Missing syntax location in ${file}`);
    const start = identity.start;
    const end = identity.end;
    const fingerprint = fingerprintOf(
      rule,
      tokens
        .filter((token) => token.start >= start && token.end <= end && token.start < token.end)
        .map((token) => code.slice(token.start, token.end)),
    );
    findings.push({ file, line: node.loc.start.line, rule, fingerprint });
  };

  traverse(script.program, (node, ancestors) => {
    const parent = ancestors.at(-1)?.node;
    if (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion') {
      const kind = assertionType(node.typeAnnotation);
      if (kind) {
        let outer: Node = node;
        for (const { node: ancestor } of [...ancestors].reverse()) {
          if (
            (ancestor.type === 'TSAsExpression' || ancestor.type === 'TSTypeAssertion') &&
            ancestor.expression === outer
          )
            outer = ancestor;
          else break;
        }
        report(`assertion-to-${kind}`, node, outer);
      }
    }
    if (node.type === 'CatchClause' && node.body.body.length === 0)
      report('empty-catch', node, parent?.type === 'TryStatement' ? parent : node);
    if (!renderer) return;
    if (node.type === 'VariableDeclaration' && (node.kind === 'let' || node.kind === 'var')) {
      const scope = parent?.type === 'ExportNamedDeclaration' ? ancestors.at(-2)?.node : parent;
      if (scope?.type === 'Program') report('renderer-module-variable', node);
      else if (node.declarations.some(({ id }) => isIdentifier(id, { name: 'active' })))
        report('renderer-active-guard', node);
    }
    if (node.type === 'ImportDeclaration' && node.source.value === 'react') {
      for (const specifier of node.specifiers)
        if (
          specifier.type === 'ImportSpecifier' &&
          isIdentifier(specifier.imported) &&
          manualMemo.test(specifier.imported.name)
        )
          report('manual-react-memo', specifier);
    }
    if (
      node.type === 'MemberExpression' &&
      isIdentifier(node.object, { name: 'React' }) &&
      ((isIdentifier(node.property) && manualMemo.test(node.property.name)) ||
        (isStringLiteral(node.property) && manualMemo.test(node.property.value)))
    )
      report('manual-react-memo', node);
    if (
      file.endsWith('.tsx') &&
      node.type === 'CallExpression' &&
      isIdentifier(node.callee, { name: 'setTimeout' })
    ) {
      const ownerIndex = ancestors.findLastIndex(({ node }) => isFunction(node));
      const owner = ancestors[ownerIndex]?.node;
      const declaration = ancestors[ownerIndex - 1]?.node;
      const name = isFunctionDeclaration(owner)
        ? owner.id
        : isArrowFunctionExpression(owner) && declaration?.type === 'VariableDeclarator'
          ? declaration.id
          : undefined;
      if (isIdentifier(name) && /^[A-Z]/.test(name.name)) report('timer-during-render', node);
    }
  });
  return findings;
}

export function scanSource(root: string) {
  return repositoryFiles(root, 'src', 'scripts', 'test', '*.config.ts', 'vitest.shared.ts')
    .filter((file) => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file))
    .flatMap((file) => sourceFindings(file, readFileSync(join(root, file), 'utf8')));
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  const root = resolve(import.meta.dirname, '../..');
  const findings = scanSource(root);
  verifyInventory(root, baseline, findings, process.argv[2] === '--prune');
  console.log(`Source inventory: ${findings.length} recorded findings.`);
}
