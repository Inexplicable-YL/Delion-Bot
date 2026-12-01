import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const sourceRoot = join(root, 'src');
const modulesRoot = join(sourceRoot, 'modules');

function* sourceFiles(directory: string): Generator<string> {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) yield* sourceFiles(path);
    else if (/\.tsx?$/.test(name)) yield path;
  }
}

function targetOf(file: string, specifier: string): string | null {
  const base = specifier.startsWith('@/')
    ? join(sourceRoot, 'app/renderer', specifier.slice(2))
    : specifier.startsWith('.')
      ? resolve(dirname(file), specifier)
      : null;
  if (!base) return null;
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function specifiersOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [
    ...text.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g),
    ...text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g),
  ].map((match) => match[1]!.replace(/\?raw$/, ''));
}

function moduleOf(file: string): string | null {
  if (!file.startsWith(modulesRoot)) return null;
  const [name, ...rest] = relative(modulesRoot, file).split(/[\\/]/);
  return rest.length > 0 && name ? name : null;
}

export function moduleEdges(): Map<string, Set<string>> {
  const edges = new Map<string, Set<string>>();
  for (const file of sourceFiles(modulesRoot)) {
    const from = moduleOf(file);
    if (!from) continue;
    for (const specifier of specifiersOf(file)) {
      const target = targetOf(file, specifier);
      const to = target && moduleOf(target);
      if (!to || to === from) continue;
      const targets = edges.get(from) ?? new Set<string>();
      targets.add(to);
      edges.set(from, targets);
    }
  }
  return edges;
}

export function moduleCycles(edges: Map<string, Set<string>> = moduleEdges()): string[][] {
  const nodes = [
    ...new Set([...edges.keys(), ...[...edges.values()].flatMap((set) => [...set])]),
  ].sort();
  for (const node of nodes) if (!edges.has(node)) edges.set(node, new Set());

  let index = 0;
  const indices = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const connect = (node: string): void => {
    indices.set(node, index);
    lowLinks.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of edges.get(node)!) {
      if (!indices.has(next)) {
        connect(next);
        lowLinks.set(node, Math.min(lowLinks.get(node)!, lowLinks.get(next)!));
      } else if (onStack.has(next)) {
        lowLinks.set(node, Math.min(lowLinks.get(node)!, indices.get(next)!));
      }
    }
    if (lowLinks.get(node) !== indices.get(node)) return;
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      onStack.delete(member);
      component.push(member);
    } while (member !== node);
    if (component.length > 1) cycles.push(component.sort());
  };

  for (const node of nodes) if (!indices.has(node)) connect(node);
  return cycles;
}

export function cyclePath(edges: Map<string, Set<string>>, component: string[]): string[] {
  const members = new Set(component);
  const start = component[0];
  if (!start) return [];
  const walk = (node: string, path: string[], seen: Set<string>): string[] | null => {
    for (const next of [...(edges.get(node) ?? [])].filter((to) => members.has(to)).sort()) {
      if (next === start) return [...path, start];
      if (seen.has(next)) continue;
      const found = walk(next, [...path, next], new Set([...seen, next]));
      if (found) return found;
    }
    return null;
  };
  return walk(start, [start], new Set([start])) ?? component;
}
