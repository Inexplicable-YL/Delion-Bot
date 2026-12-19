import type { ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import { connectorRecovery } from '../../../../src/core/agent/context/connector-recovery';
import { loadPi } from '../../../../src/core/agent/pi';
import {
  createToolDisclosure,
  discloseConnectorTools,
} from '../../../../src/core/capabilities/tool-search';
import { createRunCodeTool } from '../../../../src/core/capabilities/run-code';
import { provideTestHostPorts } from '../../host-mock';

provideTestHostPorts({});

const catalog: ToolDefinition[] = Array.from({ length: 66 }, (_, i) => ({
  name: 'mcp_docs_' + i,
  label: 'docs',
  description: 'Access record ' + i,
  parameters: {
    type: 'object',
    properties: { field: { type: 'string' } },
  } as ToolDefinition['parameters'],
  namespace: { name: 'docs' },
  execute: vi.fn(),
}));

function searchResult(details: unknown, toolName = 'tool_search') {
  return {
    role: 'toolResult' as const,
    timestamp: 1,
    toolCallId: 'search',
    toolName,
    details: JSON.parse(JSON.stringify(details)),
    isError: false,
    content: [{ type: 'text' as const, text: 'response' }],
  };
}

it('restores completed searches from nested programs and retains the usual connector execution gate', async () => {
  const pi = await loadPi();
  const manager = pi.SessionManager.inMemory();
  const first = createToolDisclosure();
  const tools = discloseConnectorTools(first, catalog, true);
  const query = tools.at(-2)!;
  const program = createRunCodeTool('lookup', first);
  const context: Pick<ExtensionToolContext, 'tools' | 'executeTool'> = {
    tools: tools.map((tool) => ({ ...tool, execute: vi.fn() })),
    executeTool: async (name, args) => ({
      result: await query.execute('search', args, undefined, undefined, {} as ExtensionToolContext),
      isError: false,
      toolCall: {
        type: 'toolCall',
        id: 'search',
        name,
        arguments: JSON.parse(JSON.stringify(args)),
      },
      durationMs: 1,
    }),
  };
  const response = await program.execute(
    'program',
    { code: "return (await tools.tool_search({query:'mcp_docs_1 mcp_docs_2'})).data.tools.length" },
    undefined,
    undefined,
    context as ExtensionToolContext,
  );
  expect(response.content[0]).toMatchObject({ text: '2' });
  manager.appendMessage(searchResult(response.details, 'run_code'));
  const restored = createToolDisclosure();
  const current = catalog.slice();
  current[2] = { ...current[2]!, namespace: { name: 'another server' } };
  const invoke = discloseConnectorTools(restored, current, true).at(-1)!;
  const recover = connectorRecovery(restored);
  expect(recover(manager.getBranch(), 32000)).toBeUndefined();
  const executeTool = vi.fn().mockResolvedValue({ isError: false, result: { content: [] } });
  const execution: Pick<ExtensionToolContext, 'executeTool'> = { executeTool };
  const invokeByName = (name: string) =>
    invoke.execute(
      'invoke',
      { tool_name: name },
      undefined,
      undefined,
      execution as ExtensionToolContext,
    );
  expect((await invokeByName('mcp_docs_2')).isError).toBe(true);
  expect((await invokeByName('mcp_docs_1')).isError).toBe(false);
  expect(executeTool).toHaveBeenCalledTimes(1);
  expect(executeTool).toHaveBeenCalledWith('mcp_docs_1', {}, expect.anything());
});

it('carries only compacted definitions, bounds the reminder and invalidates it at edits and branch changes', async () => {
  const pi = await loadPi();
  const manager = pi.SessionManager.inMemory();
  const discovery = createToolDisclosure();
  const search = discloseConnectorTools(discovery, catalog, true).at(-2)!;
  const record = async (query: string) => {
    const result = await search.execute(
      'search',
      { query, limit: 20 },
      undefined,
      undefined,
      {} as ExtensionToolContext,
    );
    return manager.appendMessage(searchResult(result.details));
  };
  const base = manager.appendMessage({ role: 'user', timestamp: 1, content: 'start' });
  await record('docs');
  const kept = await record('mcp_docs_0');
  manager.appendCompaction('reduce', kept, 30000);
  const disclosure = createToolDisclosure();
  discloseConnectorTools(disclosure, catalog, true);
  const recover = connectorRecovery(disclosure);
  const context = recover(manager.getBranch(), 4096)!;
  expect(Buffer.byteLength(context)).toBeLessThanOrEqual(512);
  expect(context).toContain('mcp_docs_');
  expect(context).not.toContain('"mcp_docs_0"');
  expect(disclosure.loaded.has('mcp_docs_0')).toBe(true);
  const expanded = recover(manager.getBranch(), 128000)!;
  expect(expanded.length).toBeGreaterThan(context.length);
  expect(expanded).toContain('"parameters"');
  manager.appendCompaction('again', null, 30000);
  expect(recover(manager.getBranch(), 128000)).toContain('"mcp_docs_0"');
  manager.appendContextEdit(kept, null);
  expect(recover(manager.getBranch(), 128000)).toBeUndefined();
  expect(disclosure.loaded.size).toBe(0);
  manager.branch(base);
  await record('mcp_docs_22');
  recover(manager.getBranch(), 128000);
  expect([...disclosure.loaded]).toEqual(['mcp_docs_22']);
});

it('resumes only the last confirmed fragment of an unchanged schema in the current context', async () => {
  const pi = await loadPi();
  const manager = pi.SessionManager.inMemory();
  const large = { ...catalog[0]!, description: '文'.repeat(12000) };
  const pool = [large, ...catalog.slice(1)];
  const search = discloseConnectorTools(createToolDisclosure(), pool, true).at(-2)!;
  const result = await search.execute(
    'first',
    { query: large.name },
    undefined,
    undefined,
    {} as ExtensionToolContext,
  );
  manager.appendMessage(searchResult(result.details));
  const disclosure = createToolDisclosure();
  const next = discloseConnectorTools(disclosure, pool, true).at(-2)!;
  const recover = connectorRecovery(disclosure);
  recover(manager.getBranch(), 128000);
  expect(disclosure.loaded.size).toBe(0);
  const page = result.structuredContent as { nextSchemaOffset: number };
  const resume = () =>
    next.execute(
      'next',
      { query: large.name, schemaOffset: page.nextSchemaOffset },
      undefined,
      undefined,
      {} as ExtensionToolContext,
    );
  expect((await resume()).structuredContent).toMatchObject({ schema: { complete: true } });
  manager.appendCompaction('new segment', null, 12000);
  recover(manager.getBranch(), 128000);
  expect((await resume()).isError).toBe(true);
  expect(disclosure.loaded.size).toBe(0);
});
