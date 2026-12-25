import { expect, it, vi } from 'vitest';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import {
  prepareDisclosure,
  disclosed,
} from '../../../../../src/core/agent/turn/assembly/disclosure';
import { DefinitionIntake } from '../../../../../src/core/agent/turn/assembly/definition';
import {
  TurnCatalog,
  type CatalogSource,
} from '../../../../../src/core/agent/turn/assembly/catalog';
import { connectorDigest } from '../../../../../src/core/capabilities/connector-results';
import { createToolDisclosure } from '../../../../../src/core/capabilities/tool-search';
function tool(name: string): ToolDefinition {
  return {
    name,
    label: name,
    description: name,
    namespace: { name: 'one' },
    parameters: { type: 'object', properties: {} },
    async execute() {
      return { content: [], details: undefined };
    },
  };
}
function fixture() {
  const tools = Array.from({ length: 65 }, (_, i) => tool('mcp_test_' + i));
  const connectors = new Set(tools.map((t) => t.name));
  const disclosure = createToolDisclosure();
  const disabled = new Set<string>();
  const publish = vi.fn();
  const prepare = (definitions = tools, window = 4096, model = 'a') =>
    prepareDisclosure({
      tools: definitions,
      connectors,
      disabled,
      disclosure,
      model,
      window,
      enabled: true,
      publish,
    });
  const loaded = () => {
    const first = tools[0]!;
    disclosure.loaded.add(first.name);
    disclosure.loadedSchemas.set(first.name, connectorDigest(first));
    return first;
  };
  return { disclosure, tools, disabled, publish, prepare, loaded };
}
it('retains the last published schema until commit and rejects out of order stages', () => {
  const f = fixture();
  f.prepare().commit();
  const first = f.loaded();
  const stale = f.prepare();
  const update = f.prepare([{ ...first, namespace: { name: 'two' } }, ...f.tools.slice(1)]);
  expect(f.disclosure.loaded.has(first.name)).toBe(true);
  update.commit();
  expect(f.disclosure.loaded.has(first.name)).toBe(false);
  expect(stale.current?.()).toBe(false);
  expect(stale.commit).toThrow(/Obsolete/);
  expect(f.publish).toHaveBeenCalledTimes(2);
});
it('quarantines failed publication without leaking the staged route or schemas', async () => {
  const f = fixture();
  const model = { id: 'one', provider: 'provider', contextWindow: 100 };
  let revision = 0;
  const source: CatalogSource = {
    mode: 'full',
    getMode: () => 'full',
    owner: 's',
    stableTools: [],
    revision: () => revision,
    stageTools: f.prepare,
    disclosure: f.disclosure,
    loadTools: async () => f.tools,
  };
  const catalog = new TurnCatalog(source, [], true, (t) => t);
  const api = { registerTool: vi.fn(), setActiveTools: vi.fn(), getActiveTools: () => [] };
  catalog.register(api, f.tools, 'full', model);
  const first = f.loaded();
  expect(catalog.canInvoke(first.name)).toBe(false);
  expect(catalog.canInvoke(first.name, 'run_code')).toBe(true);
  const old = f.disclosure.deferred;
  revision++;
  expect(catalog.canDispatch(first.name)).toBe(false);
  f.tools[0] = { ...first, description: 'changed' };
  api.registerTool.mockImplementationOnce(() => {
    throw Error('failed');
  });
  await expect(catalog.refresh(api, { ...model, id: 'next' })).rejects.toThrow(/failed/);
  expect(f.disclosure.deferred).toBe(old);
  expect(f.publish).toHaveBeenCalledTimes(1);
  await catalog.refresh(api, model);
  expect(catalog.canInvoke(first.name, 'run_code')).toBe(false);
  expect(catalog.canDispatch(first.name)).toBe(true);
  expect(f.disclosure.loaded.size).toBe(0);
});
it('excludes disabled connectors from discovery and invocation', () => {
  const f = fixture();
  const first = f.loaded();
  f.disabled.add(first.name);
  const stage = f.prepare(f.tools, 50);
  stage.commit();
  expect(stage.tools.map((t) => t.name)).not.toContain(first.name);
  expect(f.disclosure.deferred.map((t) => t.name)).not.toContain(first.name);
  expect(disclosed(f.disclosure, { ...first, exposure: 'deferred' })).toBe(false);
});
it('does not evaluate schema getters or mutable references while publishing', () => {
  const read = vi.fn();
  const target = tool('a');
  Object.defineProperty(target.parameters, 'properties', { get: read, enumerable: true });
  expect(() => new DefinitionIntake().capture(target)).toThrow(/accessor/);
  expect(read).not.toHaveBeenCalled();
  const clean = tool('b');
  Object.assign(clean.parameters, { [Symbol('kind')]: 'Object' });
  const installed = new DefinitionIntake().capture(clean);
  clean.namespace!.name = 'other';
  expect(installed.namespace?.name).toBe('one');
  expect(installed.parameters).toEqual({ type: 'object', properties: {} });
});

it('keeps a local read alive while revoking connector and program operations on a registry change', () => {
  const f = fixture();
  const sourceRevision = new AbortController();
  let revision = 1;
  const read = { ...tool('read'), namespace: undefined };
  const program = { ...tool('run_code'), namespace: undefined };
  const source: CatalogSource = {
    owner: 's',
    mode: 'full',
    getMode: () => 'full',
    stableTools: [read, program],
    disclosure: f.disclosure,
    stageTools: f.prepare,
    revision: () => revision,
    revisionSignal: () => sourceRevision.signal,
    loadTools: async () => f.tools,
  };
  const catalog = new TurnCatalog(source, [], true, (t) => t);
  const api = { registerTool: vi.fn(), setActiveTools: vi.fn(), getActiveTools: () => [] };
  catalog.register(api, [read, program, ...f.tools], 'full', {
    id: 'a',
    provider: 'p',
    contextWindow: 4096,
  });
  const local = catalog.signalFor('read');
  const connector = catalog.signalFor(f.tools[0]!.name);
  const runtime = catalog.signalFor('run_code');
  revision++;
  sourceRevision.abort();
  expect(connector.aborted).toBe(true);
  expect(runtime.aborted).toBe(true);
  expect(local.aborted).toBe(false);
  expect(catalog.canDispatch('read')).toBe(true);
  expect(catalog.canDispatch(f.tools[0]!.name)).toBe(false);
  catalog.setProgram(false);
  expect(local.aborted).toBe(true);
});
