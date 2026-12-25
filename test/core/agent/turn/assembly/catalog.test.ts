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

it('repairs JSON-encoded structured fields only when the complete result validates', async () => {
  const schema = {
    type: 'object',
    properties: { list: { type: 'array', items: { type: 'integer' } } },
    required: ['list'],
  };
  const input = { list: '[1,2]' };
  const result = await repairRuntimeToolInput(schema, input);
  expect(result).toEqual({ value: { list: [1, 2] }, validation: { valid: true } });
  expect(input.list).toBe('[1,2]');
  expect((await repairRuntimeToolInput(schema, { list: '["bad"]' })).validation.valid).toBe(false);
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

it('does not dispatch altered arguments after the check, even if changed in place', () => {
  const { admission } = fixture();
  const request = { ...call, input: { path: 'approved', values: [1] } };
  admission.reserve(request);
  admission.admit(request.toolCallId);
  request.input.values.push(2);
  expect(admission.start(request.toolCallId, 'write', request.input)).toBeUndefined();
  request.input.values.pop();
  expect(admission.start(request.toolCallId, 'write', request.input)).toBeUndefined();
});
it('propagates parent termination to running children, preserving other roots', () => {
  const { admission } = fixture(true);
  function begin(id: string, parent?: string) {
    const name = parent ? 'write' : 'run_code';
    const item = { toolCallId: id, toolName: name, input: {}, parentToolCallId: parent };
    expect(admission.reserve(item)).toBeUndefined();
    expect(admission.admit(id)).toBeUndefined();
    expect(admission.start(id, name)).toMatchObject({ toolName: name });
    return admission.signal(id);
  }
  const first = begin('first');
  const child = begin('one', 'first');
  const sibling = begin('two', 'first');
  const other = begin('other');
  admission.finish('one');
  expect(child.aborted).toBe(true);
  expect(first.aborted).toBe(false);
  expect(sibling.aborted).toBe(false);
  admission.finish('first');
  expect(sibling.aborted).toBe(true);
  expect(admission.active('two')).toBe(false);
  expect(other.aborted).toBe(false);
  admission.reset();
  expect(other.aborted).toBe(true);
});
it('invalidates running calls and pending approvals when the catalog is replaced', async () => {
  const { admission, catalog, setMode, api } = fixture();
  admission.reserve(call);
  admission.admit(call.toolCallId);
  admission.start(call.toolCallId, call.toolName);
  const signal = admission.signal(call.toolCallId);
  const pending = { ...call, toolCallId: 'pending' };
  admission.reserve(pending);
  setMode('plan');
  await catalog.refresh(api, model);
  expect(signal.aborted).toBe(true);
  expect(admission.admit('pending')).toContain('expired');
  expect(admission.active(call.toolCallId)).toBe(false);
});
it('prevents child execution after upstream cancellation without waiting for the parent result', () => {
  const { admission } = fixture(true);
  const parent = { ...call, toolName: 'run_code', toolCallId: 'parent' };
  admission.reserve(parent);
  admission.admit('parent');
  admission.start('parent', 'run_code');
  const controller = new AbortController();
  admission.signal('parent', controller.signal);
  admission.reserve({ ...call, parentToolCallId: 'parent' });
  admission.admit(call.toolCallId);
  controller.abort();
  expect(admission.start(call.toolCallId, call.toolName)).toBeUndefined();
});

it('does not signal cancellation for a completed approval but retires its pending children', () => {
  const { admission } = fixture(true);
  const parent = { ...call, toolName: 'run_code', toolCallId: 'root' };
  admission.reserve(parent);
  admission.admit('root');
  admission.start('root', 'run_code');
  const signal = admission.signal('root');
  admission.reserve({ ...call, parentToolCallId: 'root' });
  admission.admit(call.toolCallId);
  admission.start(call.toolCallId, call.toolName);
  const child = admission.signal(call.toolCallId);
  admission.complete('root');
  expect(child.aborted).toBe(true);
  expect(signal.aborted).toBe(false);
  expect(admission.active('root')).toBe(false);
});
it('allows a hook rewrite only after reauthorizing the new arguments', async () => {
  const { admission } = fixture();
  admission.reserve(call);
  admission.admit(call.toolCallId);
  admission.start(call.toolCallId, call.toolName);
  const update = { path: 'new' };
  const check = vi.fn(async () => {
    expect(admission.active(call.toolCallId)).toBe(false);
    return undefined;
  });
  expect(await admission.rewrite(call.toolCallId, update, check)).toBeUndefined();
  expect(check).toHaveBeenCalledWith({ ...call, input: update });
  expect(admission.active(call.toolCallId, {})).toBe(false);
  expect(admission.active(call.toolCallId, update)).toBe(true);
});
it('never accepts a different rewrite than the one reviewed during an async approval', async () => {
  const { admission } = fixture();
  admission.reserve(call);
  admission.admit(call.toolCallId);
  admission.start(call.toolCallId, call.toolName);
  const input = { path: 'a' };
  expect(
    await admission.rewrite(call.toolCallId, input, async () => {
      input.path = 'b';
      return undefined;
    }),
  ).toContain('expired');
  expect(admission.active(call.toolCallId, input)).toBe(false);
});

it('isolates the prompt prefix from mutations by consumers and tool owners', () => {
  const { source, catalog } = fixture();
  const first = catalog.prefix(model, 'test');
  const read = first.tools.find((item) => item.name === 'read')!;
  const initial = structuredClone(read.parameters);
  Object.assign(read.parameters, { additionalProperties: true });
  Object.assign(source.stableTools[0]!.parameters, { title: 'changed' });
  const second = catalog.prefix(model, 'test');
  expect(second.tools.find((item) => item.name === 'read')?.parameters).toEqual(initial);
  expect(second.tools.find((item) => item.name === 'read')?.parameters).not.toBe(read.parameters);
  catalog.rebuild();
  expect(
    catalog.prefix(model, 'test').tools.find((item) => item.name === 'read')?.parameters,
  ).toMatchObject({ title: 'changed' });
});
it('blocks dispatch during partial publication and recovers on a refresh in the same mode', async () => {
  const { source, api, catalog, registerTool } = fixture();
  const before = catalog.signal;
  const prior = registerTool.mock.calls[0]![0];
  const failed = vi
    .fn()
    .mockImplementationOnce(() => {
      expect(catalog.canDispatch('read')).toBe(false);
    })
    .mockImplementationOnce(() => {
      throw new Error('interrupted');
    });
  const defs = ['read', 'write'].map((name) => ({
    ...tool(name),
    parameters: { type: 'object', properties: { file: { type: 'string' } } },
  }));
  expect(() => catalog.register({ ...api, registerTool: failed }, defs, 'full', model)).toThrow(
    'interrupted',
  );
  expect(before.aborted).toBe(true);
  expect(catalog.canDispatch('read')).toBe(false);
  expect(await prior.execute('call', {})).toMatchObject({ isError: true });
  source.loadTools = async () => defs;
  await catalog.refresh(api, model);
  expect(catalog.canDispatch('read')).toBe(true);
  expect(await failed.mock.calls[0]![0].execute('call', {})).toMatchObject({ isError: true });
  expect(await prior.execute('call', {})).toMatchObject({ isError: true });
});
it('does not reactivate a previously removed declaration when a name is reused', async () => {
  const { api, catalog, registerTool, source } = fixture();
  const extra = tool('extra');
  catalog.register(api, [extra], 'full', model);
  const old = registerTool.mock.calls.at(-1)![0];
  catalog.register(api, source.stableTools, 'full', model);
  catalog.register(api, [extra], 'full', model);
  expect(catalog.canDispatch('extra')).toBe(true);
  expect(await old.execute('old', {})).toMatchObject({ isError: true });
  expect(await registerTool.mock.calls.at(-1)![0].execute('new', {})).toMatchObject({
    content: [],
  });
});
it('refreshes the model-bound tool set on API or endpoint changes only once', async () => {
  const { catalog, source, api } = fixture();
  const prepare = vi.fn((list: ToolDefinition[]) => list);
  source.prepareTools = prepare;
  const next = { ...model, api: 'messages', baseUrl: 'https://model.invalid' };
  const previous = catalog.signal;
  await catalog.refresh(api, next);
  expect(previous.aborted).toBe(true);
  await catalog.refresh(api, next);
  expect(prepare).toHaveBeenCalledTimes(1);
  await catalog.refresh(api, { ...next, baseUrl: 'https://alternative.invalid' });
  expect(prepare).toHaveBeenCalledTimes(2);
});

it('prevents a retired invocation from closing or rewriting a later turn that reused its ID', async () => {
  const catalog = {
    epoch: 1,
    ptc: false,
    signal: new AbortController().signal,
    canDispatch: () => true,
    canBind: () => true,
  };
  const gate = new ToolAdmission(catalog);
  const request = { toolCallId: 'shared', toolName: 'read', input: { path: 'first' } };
  const begin = (input: typeof request.input) => {
    expect(gate.reserve({ ...request, input })).toBeUndefined();
    expect(gate.admit('shared')).toBeUndefined();
    return gate.claim('shared', 'read', input)!;
  };
  const first = begin(request.input);
  gate.reset();
  const next = begin({ path: 'second' });
  expect(first.current()).toBe(false);
  expect(first.signal.aborted).toBe(true);
  const review = vi.fn(async () => undefined);
  expect(await first.rewrite({ path: 'stale' }, review)).toContain('expired');
  expect(review).not.toHaveBeenCalled();
  first.complete();
  expect(next.approved({ path: 'second' })).toBe(true);
  next.complete();
  expect(next.current()).toBe(false);
});
