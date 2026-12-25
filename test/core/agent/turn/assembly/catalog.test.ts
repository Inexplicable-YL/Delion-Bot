import { repairRuntimeToolInput } from '../../../../../src/core/agent/turn/assembly/repair';
import { toolSignature } from '../../../../../src/core/agent/turn/assembly/schema-signature';
import { it, expect, vi } from 'vitest';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import {
  TurnCatalog,
  type CatalogApi,
  type CatalogSource,
} from '../../../../../src/core/agent/turn/assembly/catalog';
import { ToolAdmission } from '../../../../../src/core/agent/turn/execution/admission';
const model = { provider: 'test', id: 'first', contextWindow: 4096 };
function tool(name: string, description = name): ToolDefinition {
  return {
    name,
    label: name,
    description,
    parameters: { type: 'object', properties: {} },
    async execute() {
      return { content: [], details: undefined };
    },
  };
}
function fixture(program = false) {
  let mode: CatalogSource['mode'] = 'full';
  let active: string[] = [];
  const registerTool = vi.fn();
  const api: CatalogApi = {
    getActiveTools: () => active,
    setActiveTools: (names) => {
      active = names;
    },
    registerTool,
  };
  const source: CatalogSource = {
    owner: 's',
    mode,
    getMode: () => mode,
    stableTools: [tool('read'), tool('write')],
    loadTools: async (current) =>
      current === 'plan' ? [tool('read')] : [tool('read'), tool('write')],
  };
  const catalog = new TurnCatalog(source, ['disabled'], program, (t) => t);
  catalog.register(api, [...source.stableTools, tool('run_code'), tool('disabled')], mode, model);
  return {
    api,
    source,
    catalog,
    registerTool,
    admission: new ToolAdmission(catalog),
    setMode(next: CatalogSource['mode']) {
      mode = next;
    },
  };
}
const call = { toolName: 'write', toolCallId: 'child', input: {} };
it('keeps declarations stable but revokes tickets on a mode change', async () => {
  const { catalog, api, setMode, admission } = fixture();
  expect(admission.reserve(call)).toBeUndefined();
  expect(admission.admit('child')).toBeUndefined();
  setMode('plan');
  expect(admission.start('child', 'write')).toBeUndefined();
  await catalog.refresh(api, model);
  expect(api.getActiveTools()).toEqual(['read', 'write']);
  expect(catalog.available()).toEqual(['read']);
  expect(catalog.canDispatch('write')).toBe(false);
  expect(catalog.prefix(model, 'plan').tools.map((t) => t.name)).toEqual(['read']);
});
it('does not install an obsolete load after an asynchronous change', async () => {
  const { catalog, source, api, setMode } = fixture();
  source.loadTools = async () => {
    setMode('full');
    return [tool('stale')];
  };
  setMode('plan');
  await catalog.refresh(api, model);
  expect(catalog.canDispatch('stale')).toBe(false);
  expect(catalog.canDispatch('write')).toBe(true);
});
it('rejects ambiguous registrations before publishing anything', () => {
  const { api, catalog, registerTool } = fixture();
  const count = registerTool.mock.calls.length;
  expect(() => catalog.register(api, [tool('double'), tool('double')], 'full', model)).toThrow(
    /Ambiguous/,
  );
  expect(registerTool).toHaveBeenCalledTimes(count);
  expect(catalog.canDispatch('read')).toBe(true);
});
it('requires live parents for program calls and consumes each ticket once', () => {
  const { catalog, admission } = fixture(true);
  expect(catalog.canBind('disabled')).toBe(false);
  expect(admission.reserve(call)).toContain('run_code');
  expect(admission.reserve({ ...call, toolCallId: 'a', parentToolCallId: 'p' })).toContain(
    'parent',
  );
  const parent = { toolName: 'run_code', toolCallId: 'p', input: {} };
  admission.reserve(parent);
  admission.admit('p');
  expect(admission.start('p', 'run_code')).toEqual(parent);
  const item = { ...call, parentToolCallId: 'p', toolCallId: 'b' };
  expect(admission.reserve(item)).toBeUndefined();
  admission.admit('b');
  expect(admission.start('b', 'write')).toEqual(item);
  expect(admission.start('b', 'write')).toBeUndefined();
  admission.finish('p');
  expect(admission.active('b')).toBe(false);
  expect(admission.reserve(item)).toContain('Duplicate');
});
it('cancels an in-flight refresh without leaking new bindings', async () => {
  const { source, setMode, api, catalog } = fixture();
  const controller = new AbortController();
  source.loadTools = async () => {
    controller.abort();
    return [tool('stale')];
  };
  setMode('plan');
  await expect(catalog.refresh(api, model, controller.signal)).rejects.toThrow();
  expect(catalog.mode).toBe('full');
  expect(catalog.canDispatch('stale')).toBe(false);
});

it('repairs JSON-encoded structured fields only when the complete result validates', () => {
  const schema = {
    type: 'object',
    properties: { list: { type: 'array', items: { type: 'integer' } } },
    required: ['list'],
  };
  const input = { list: '[1,2]' };
  const result = repairRuntimeToolInput(schema, input);
  expect(result).toEqual({ value: { list: [1, 2] }, validation: { valid: true } });
  expect(input.list).toBe('[1,2]');
  expect(repairRuntimeToolInput(schema, { list: '["bad"]' }).validation.valid).toBe(false);
});
it('bounds recursive references and preserves the local type name', () => {
  const node = { type: 'object', properties: { next: { $ref: '#/$defs/Node' } } };
  const signature = toolSignature('graph', { ...node, $defs: { Node: node } }, 'Result', new Set());
  expect(signature.aliases).toHaveLength(1);
  expect(signature.lines.join(' ')).toContain('T_graph_Node');
});

it('registers a replacement schema without rewriting the stable model description', async () => {
  const { catalog, source, registerTool, api, setMode } = fixture();
  const updated = {
    ...tool('read', 'different'),
    parameters: { type: 'object', properties: { file: { type: 'string' } } },
  };
  source.loadTools = async () => [updated];
  const previous = registerTool.mock.calls.find(([value]) => value.name === 'read')?.[0];
  setMode('plan');
  await catalog.refresh(api, model);
  expect(registerTool).toHaveBeenLastCalledWith(
    expect.objectContaining({
      name: 'read',
      description: 'read',
      parameters: expect.objectContaining({
        properties: expect.objectContaining({ file: { type: 'string' } }),
      }),
    }),
  );
  expect(await previous.execute('old', {})).toMatchObject({ isError: true });
});
