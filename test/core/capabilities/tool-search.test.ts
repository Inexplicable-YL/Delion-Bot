import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import {
  createToolDisclosure,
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

it('declares connector tools directly until they exceed the budget or the switch is off', () => {
  const few = connectors.slice(0, 3);
  expect(discloseConnectorTools(createToolDisclosure(), few, true)).toBe(few);
  expect(discloseConnectorTools(createToolDisclosure(), connectors, false)).toBe(connectors);
  const disclosure = createToolDisclosure();
  const tools = discloseConnectorTools(disclosure, connectors, true);
  expect(disclosure.deferred).toBe(connectors);
  expect(tools.every(({ exposure }) => exposure === 'deferred')).toBe(true);
  const long = (text: string) =>
    Array.from({ length: 9 }, (_, index) => connector('notes', `note_${index}`, text));
  const ascii = long('a'.repeat(3_100));
  expect(discloseConnectorTools(createToolDisclosure(), ascii, true)).toBe(ascii);
  const chinese = long('笔'.repeat(3_100));
  expect(
    discloseConnectorTools(createToolDisclosure(), chinese, true).every(
      ({ exposure }) => exposure === 'deferred',
    ),
  ).toBe(true);
});

it('lists servers with tool names within the catalog budget', () => {
  const prompt = toolDisclosurePrompt([
    ...connectors,
    ...Array.from({ length: 1_000 }, (_, index) => connector('drive', `file_${index}`, 'File')),
  ]);
  expect(prompt).toContain(
    '- calendar: 2 tools (mcp_calendar_create_event, mcp_calendar_list_events)',
  );
  expect(prompt).toMatch(/- drive: 1000 tools$/);
  expect(prompt).not.toContain('mcp_drive_file_0');
});
