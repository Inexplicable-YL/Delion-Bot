import type { ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import {
  createToolDisclosure,
  definitionTokens,
  discloseConnectorTools,
  toolDisclosurePrompt,
} from '../../../src/core/capabilities/tool-search';

const connector = (server: string, name: string, description: string): ToolDefinition => ({
  name: `mcp_${server}_${name}`,
  label: name,
  description: `[MCP ${server}] ${description}`,
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: 'x'.repeat(200) } },
  } as ToolDefinition['parameters'],
  namespace: { name: server },
  execute: vi.fn(),
});

const connectors = [
  connector('calendar', 'create_event', 'Create a calendar event'),
  connector('calendar', 'list_events', 'List upcoming events'),
  connector('github', 'create_issue', 'Open an issue in a repository'),
  ...Array.from({ length: 70 }, (_, index) =>
    connector('wiki', `page_${index}`, `Read wiki page ${index}`),
  ),
];

const run = (tool: ToolDefinition, input: object, executeTool = vi.fn(), signal?: AbortSignal) => {
  const context: Pick<ExtensionToolContext, 'executeTool'> = { executeTool };
  return tool.execute('call', input, signal, undefined, context as ExtensionToolContext);
};

it('declares connector tools directly until they exceed the budget or the switch is off', () => {
  const few = connectors.slice(0, 3);
  expect(discloseConnectorTools(createToolDisclosure(), few, true)).toBe(few);
  expect(discloseConnectorTools(createToolDisclosure(), connectors, false)).toBe(connectors);
  const disclosure = createToolDisclosure();
  const tools = discloseConnectorTools(disclosure, connectors, true);
  expect(disclosure.deferred).toBe(connectors);
  expect(tools.filter(({ exposure }) => exposure !== 'deferred').map(({ name }) => name)).toEqual([
    'tool_search',
    'mcp_invoke',
  ]);
  const declared = tools.filter(({ exposure }) => exposure !== 'deferred');
  expect(definitionTokens(declared) * 10).toBeLessThan(definitionTokens(connectors));
  const long = (text: string) =>
    Array.from({ length: 9 }, (_, index) => connector('notes', `note_${index}`, text));
  const ascii = long('a'.repeat(3_100));
  expect(discloseConnectorTools(createToolDisclosure(), ascii, true)).toBe(ascii);
  const dense = long('a1.'.repeat(1800));
  const disclosureForCode = createToolDisclosure();
  discloseConnectorTools(disclosureForCode, dense, true);
  expect(disclosureForCode.deferred).toBe(dense);
  const chinese = long('笔'.repeat(3_100));
  expect(
    discloseConnectorTools(createToolDisclosure(), chinese, true).map(({ name }) => name),
  ).toEqual([...chinese.map(({ name }) => name), 'tool_search', 'mcp_invoke']);
});

it('searches by keyword, server or exact name and only lets loaded tools be invoked', async () => {
  const disclosure = createToolDisclosure();
  const [search, invoke] = discloseConnectorTools(disclosure, connectors, true).slice(-2) as [
    ToolDefinition,
    ToolDefinition,
  ];
  const names = async (query: string, limit?: number) =>
    (
      (await run(search, { query, limit })).structuredContent as {
        tools: { name: string; server: string }[];
      }
    ).tools.map(({ name }) => name);
  const executeTool = vi.fn().mockResolvedValue({
    isError: false,
    result: { content: [{ type: 'text', text: 'created' }], details: { source: 'calendar' } },
  });
  await expect(
    run(invoke, { tool_name: 'mcp_calendar_create_event', arguments: {} }, executeTool),
  ).resolves.toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('has not been loaded') }],
  });
  await expect(run(invoke, { tool_name: 'mcp_mail_send' }, executeTool)).resolves.toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('No on-demand connector tool is named') }],
  });
  expect(executeTool).not.toHaveBeenCalled();

  expect(await names('create calendar event')).toEqual([
    'mcp_calendar_create_event',
    'mcp_calendar_list_events',
    'mcp_github_create_issue',
  ]);
  expect((await names('mcp_github_create_issue mcp_wiki_page_7', 2)).sort()).toEqual([
    'mcp_github_create_issue',
    'mcp_wiki_page_7',
  ]);
  expect(await names('wiki', 20)).toHaveLength(20);
  await expect(run(search, { query: 'spreadsheet' })).resolves.toMatchObject({
    structuredContent: { tools: [], hint: expect.stringContaining('calendar, github, wiki') },
    details: { query: 'spreadsheet', hits: [] },
  });

  const input = { title: 'Review' };
  const signal = new AbortController().signal;
  await expect(
    run(invoke, { tool_name: 'mcp_calendar_create_event', arguments: input }, executeTool, signal),
  ).resolves.toEqual({
    content: [{ type: 'text', text: 'created' }],
    details: { source: 'calendar' },
    isError: false,
  });
  expect(executeTool).toHaveBeenCalledExactlyOnceWith('mcp_calendar_create_event', input, {
    signal,
  });
});

it('lists servers with tool names within the catalog budget', () => {
  const prompt = toolDisclosurePrompt([
    ...connectors,
    ...Array.from({ length: 1_000 }, (_, index) => connector('drive', `file_${index}`, 'File')),
  ]);
  expect(prompt).toContain(
    '- calendar: 2 tools (mcp_calendar_create_event, mcp_calendar_list_events)',
  );
  expect(prompt).toMatch(/^- drive: 1000 tools$/m);
  expect(prompt).not.toContain('mcp_drive_file_0');
});

it('程序化工具调用开启时提示改为在 run_code 里搜索', () => {
  const tools = [connector('calendar', 'list_events', 'List events')];
  expect(toolDisclosurePrompt(tools)).toContain('then call mcp_invoke');
  const ptc = toolDisclosurePrompt(tools, false);
  expect(ptc).toContain('Inside run_code, call tools.tool_search');
  expect(ptc).not.toContain('mcp_invoke');
  expect(ptc).toContain('- calendar: 1 tools (mcp_calendar_list_events)');
});

it('matches compound connector names, parameter names and multilingual descriptions without loading unrelated schemas', async () => {
  const disclosure = createToolDisclosure();
  const multilingual = connector('drive', 'getPDFReport', '\u67e5\u8be2\u6708\u5ea6\u62a5\u544a');
  multilingual.parameters = {
    type: 'object',
    properties: { reportMonth: { type: 'string' } },
  } as ToolDefinition['parameters'];
  const tools = discloseConnectorTools(disclosure, [...connectors, multilingual], true);
  const search = tools.find((tool) => tool.name === 'tool_search')!;
  for (const query of ['pdf report', 'report month', '\u6708\u5ea6\u62a5\u544a']) {
    const result = await run(search, { query, limit: 1 });
    expect(result.details).toMatchObject({ hits: [multilingual.name] });
  }
  const exact = await run(search, { query: 'MCP_GITHUB_CREATE_ISSUE, mcp_calendar_list_events' });
  expect(exact.details).toMatchObject({
    hits: ['mcp_github_create_issue', 'mcp_calendar_list_events'],
  });
  expect(disclosure.loaded.size).toBe(3);
});

it('pages ranked search results without admitting tools outside the returned page', async () => {
  const disclosure = createToolDisclosure();
  const search = discloseConnectorTools(disclosure, connectors, true).find(
    (tool) => tool.name === 'tool_search',
  )!;
  const first = await run(search, { query: 'wiki', limit: 3 });
  expect(first.structuredContent).toMatchObject({ nextOffset: 3, truncated: true });
  expect(disclosure.loaded.size).toBe(3);
  const second = await run(search, { query: 'wiki', offset: 3, limit: 3 });
  expect(second.structuredContent).toMatchObject({ nextOffset: 6 });
  expect(disclosure.loaded.size).toBe(6);
});

it('keeps discovery stable when connector servers enumerate the same tools in a different order', async () => {
  const first = discloseConnectorTools(createToolDisclosure(), connectors, true).at(-2)!;
  const reversed = connectors.toReversed();
  const next = discloseConnectorTools(createToolDisclosure(), reversed, true).at(-2)!;
  expect(toolDisclosurePrompt(reversed)).toEqual(toolDisclosurePrompt(connectors));
  const query = { query: 'wiki', limit: 4, offset: 12 };
  expect((await run(first, query)).structuredContent).toEqual(
    (await run(next, query)).structuredContent,
  );
});

it('reserves space for other servers before expanding a large group in a small model window', () => {
  const pool = [
    ...Array.from({ length: 18 }, (_, i) => connector('a', 'read_document_' + i, 'Read')),
    ...Array.from({ length: 8 }, (_, i) => connector('s' + i, 'list', 'List')),
  ];
  const prompt = toolDisclosurePrompt(pool, true, 2400);
  for (const server of new Set(pool.map((tool) => tool.namespace!.name)))
    expect(prompt).toContain(server + ':');
  expect(prompt).toContain(pool.at(-1)!.name);
});

it('continues an oversized definition when the next model can fit the entire schema', async () => {
  const disclosure = createToolDisclosure();
  const tool = connector('drive', 'search', '文'.repeat(2400));
  const pool = [...connectors, tool];
  const first = discloseConnectorTools(disclosure, pool, true, 4096).at(-2)!;
  const result = await first.execute('call', { query: tool.name }, undefined, undefined, {
    model: { contextWindow: 4096 },
  } as ExtensionToolContext);
  const page = result.structuredContent as { schema: { text: string }; nextSchemaOffset: number };
  expect(page.nextSchemaOffset).toBeGreaterThan(0);
  expect(disclosure.loaded.has(tool.name)).toBe(false);
  const next = discloseConnectorTools(disclosure, pool, true, 128000).at(-2)!;
  const response = await run(next, { query: tool.name, schemaOffset: page.nextSchemaOffset });
  const last = response.structuredContent as { schema: { text: string; complete: boolean } };
  expect(last.schema.complete).toBe(true);
  expect(JSON.parse(page.schema.text + last.schema.text)).toMatchObject({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  });
  expect(disclosure.loaded.has(tool.name)).toBe(true);
});

it('requires ordered fragments before invoking a definition larger than the response budget', async () => {
  const disclosure = createToolDisclosure();
  const large = connector('archive', 'restore', String.fromCodePoint(0x1f30d).repeat(18000));
  const search = discloseConnectorTools(disclosure, [large, ...connectors], true).find(
    (tool) => tool.name === 'tool_search',
  )!;
  expect((await run(search, { query: large.name, schemaOffset: 20 })).isError).toBe(true);
  let schemaOffset: number | undefined = 0;
  let json = '';
  do {
    expect(disclosure.loaded.has(large.name)).toBe(false);
    const response = await run(search, { query: large.name, schemaOffset });
    const page = response.structuredContent as {
      schema: { text: string };
      nextSchemaOffset?: number;
    };
    json += page.schema.text;
    schemaOffset = page.nextSchemaOffset;
  } while (schemaOffset !== undefined);
  expect(JSON.parse(json)).toEqual({
    name: large.name,
    server: 'archive',
    description: large.description,
    parameters: large.parameters,
  });
  expect(disclosure.loaded.has(large.name)).toBe(true);
});

it('recomputes disclosure for smaller windows and drops loaded schemas when definitions change', async () => {
  const disclosure = createToolDisclosure();
  const pool = connectors.slice(0, 20);
  expect(discloseConnectorTools(disclosure, pool, true, 128000)).toBe(pool);
  const search = discloseConnectorTools(disclosure, pool, true, 8000).find(
    (tool) => tool.name === 'tool_search',
  )!;
  await run(search, { query: pool[0]!.name });
  expect(disclosure.loaded.has(pool[0]!.name)).toBe(true);
  const refreshed = pool.map((tool) => ({ ...tool }));
  discloseConnectorTools(disclosure, refreshed, true, 8000);
  expect(disclosure.loaded.has(pool[0]!.name)).toBe(true);
  refreshed[0] = {
    ...pool[0]!,
    parameters: {
      type: 'object',
      properties: { day: { type: 'number' } },
    } as ToolDefinition['parameters'],
  };
  discloseConnectorTools(disclosure, refreshed, true, 8000);
  expect(disclosure.loaded.has(pool[0]!.name)).toBe(false);
  expect(discloseConnectorTools(disclosure, refreshed, true, 128000)).toBe(refreshed);
});

it('browses servers and nested fields without unlocking a connector', async () => {
  const disclosure = createToolDisclosure();
  const item = connector('reports', 'read', 'Inspect reports');
  item.parameters = {
    type: 'object',
    required: ['a/b'],
    properties: { 'a/b': { type: 'object', properties: { format: { enum: ['csv', 'html'] } } } },
  } as ToolDefinition['parameters'];
  const search = discloseConnectorTools(disclosure, [...connectors, item], true).at(-2)!;
  const browse = async (view: string, options: object = {}) =>
    (await run(search, { view, server: 'reports', ...options })).structuredContent;
  expect(await browse('servers')).toMatchObject({
    items: [{ server: 'reports', tools: 1, loaded: 0 }],
  });
  expect(await browse('summary')).toMatchObject({
    items: [{ name: item.name, required: ['a/b'] }],
  });
  expect(await browse('fields', { query: item.name })).toMatchObject({
    items: [{ pointer: '/properties/a~1b', required: true }],
  });
  expect(await browse('fields', { query: item.name, pointer: '/properties/a~1b' })).toMatchObject({
    items: [{ name: 'format', options: ['csv', 'html'] }],
  });
  expect(disclosure.loaded.size).toBe(0);
  await run(search, { query: item.name });
  expect(await browse('loaded')).toMatchObject({ items: [{ name: item.name, loaded: true }] });
});
