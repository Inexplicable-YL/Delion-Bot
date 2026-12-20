import type { Operation } from './operations';
import { shortLabel } from '../text-navigation';
import { connectorRecords } from '../../../capabilities/connector-results';

function hostname(value: unknown) {
  if (typeof value !== 'string') return;
  try {
    return new URL(value).hostname;
  } catch {
    return;
  }
}

export function skillRead(item: Operation) {
  if (item.tool !== 'read_skill') return;
  const args = item.args;
  if (!args || typeof args.name !== 'string') return;
  const { name, outline, query, section, offset } = args;
  const view =
    typeof args.view === 'string'
      ? shortLabel(args.view, 48)
      : outline
        ? 'outline'
        : typeof section === 'number'
          ? 'section'
          : query
            ? 'matches'
            : 'instructions';
  return {
    name: shortLabel(name, 192),
    view,
    ...(typeof section === 'number' && { section }),
    ...(typeof offset === 'number' && { offset }),
  };
}

export function connectorUse(item: Operation) {
  if (item.tool === 'mcp_invoke') {
    const name = item.args?.tool_name;
    return typeof name === 'string' ? shortLabel(name, 192) : undefined;
  }
  if (item.tool.startsWith('mcp_')) return shortLabel(item.tool, 192);
}

export function resourceLabels(item: Operation) {
  switch (item.tool) {
    case 'web_fetch':
    case 'download_file': {
      const host = hostname(item.args?.url);
      return host ? { host: shortLabel(host, 180) } : {};
    }
    case 'read_skill':
      return skillRead(item);
    case 'nisyro': {
      const command = item.args?.command;
      if (typeof command === 'string') return { command: shortLabel(command, 120) };
      return;
    }
    case 'tool_search': {
      const records = connectorRecords(item.result?.details);
      const names = records
        .filter((entry) => entry.nextSchemaOffset === undefined)
        .map((entry) => entry.name);
      return {
        loaded: names.slice(0, 4).map((name) => shortLabel(name, 128)),
        count: names.length,
      };
    }
    default: {
      const connector = connectorUse(item);
      if (connector) return { connector };
    }
  }
}

export function outputSize(item: Operation) {
  const message = item.result;
  if (!message) return;
  let bytes = 0;
  let images = 0;
  for (const block of message.content) {
    if (block.type === 'text') bytes += Buffer.byteLength(block.text);
    else images++;
  }
  return {
    textBytes: bytes,
    ...(images && { images }),
    ...(message.nestedCalls && {
      children: message.nestedCalls.calls.length,
      complete: message.nestedCalls.complete,
    }),
    ...(item.files?.length && { artifacts: item.files.length }),
  };
}
