import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cyclePath, moduleCycles, moduleEdges } from './dependency-graph';

const modulesRoot = fileURLToPath(new URL('../../src/modules', import.meta.url));

describe('模块依赖', () => {
  it('模块之间没有环', () => {
    const edges = moduleEdges();
    const cycles = moduleCycles(edges);
    expect(
      cycles.map(
        (component) => `${component.join('、')}：${cyclePath(edges, component).join(' → ')}`,
      ),
    ).toEqual([]);
  });

  it('每个模块都出现在依赖图里，解析失效不会让检查空转', () => {
    const edges = moduleEdges();
    const nodes = new Set([...edges.keys(), ...[...edges.values()].flatMap((set) => [...set])]);
    const modules = readdirSync(modulesRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(modules.filter((name) => !nodes.has(name))).toEqual([]);
  });

  it('识别出环而不是把整张图连成一片', () => {
    const edges = new Map([
      ['a', new Set(['b'])],
      ['b', new Set(['a', 'c'])],
      ['c', new Set(['c'])],
    ]);
    expect(moduleCycles(edges)).toEqual([['a', 'b']]);
    expect(cyclePath(edges, ['a', 'b'])).toEqual(['a', 'b', 'a']);
  });
});
