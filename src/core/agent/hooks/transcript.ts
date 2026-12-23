import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { HookFormat } from '../../protocol/hook-preferences';
import { splitMeta } from '../session/message-input';
import { digest } from './config-file';
import { projectTool } from './tool-input';
import type { HookArtifacts } from './artifacts';

type Format = Exclude<HookFormat, 'native'>;

interface Source {
  id: string;
  cwd: string;
  messages: readonly AgentMessage[];
}

export interface TranscriptSource {
  current: Source;
  parent?: Source;
}

interface ToolTurn {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

interface Turn {
  role: 'user' | 'assistant' | 'toolResult' | 'summary';
  at: string;
  text: string[];
  calls?: ToolTurn[];
  callId?: string;
  error?: boolean;
}

function normalized(message: AgentMessage): Turn | undefined {
  const at = new Date(message.timestamp).toISOString();
  switch (message.role) {
    case 'user': {
      const parts =
        typeof message.content === 'string'
          ? [{ type: 'text' as const, text: message.content }]
          : message.content;
      return {
        role: 'user',
        at,
        text: parts.map((part) => (part.type === 'text' ? splitMeta(part.text).text : '[image]')),
      };
    }
    case 'assistant': {
      const calls = message.content.filter((part) => part.type === 'toolCall');
      const text = message.content.filter((part) => part.type === 'text').map((part) => part.text);
      if (!text.length && !calls.length) return;
      return { role: 'assistant', text, at, calls };
    }
    case 'toolResult':
      return {
        role: 'toolResult',
        at,
        text: message.content.map((part) => (part.type === 'text' ? part.text : '[image]')),
        callId: message.toolCallId,
        error: message.isError,
      };
    case 'compactionSummary':
      return { role: 'summary', at, text: [message.summary] };
  }
}

function claudeRow(source: Source, turn: Turn, index: number, parentUuid: string | null) {
  const uuid = digest([source.id, index, turn.at, turn.role, turn.callId].join('/')).slice(0, 32);
  const common = { sessionId: source.id, cwd: source.cwd, timestamp: turn.at, uuid, parentUuid };
  const text = turn.text.map((value) => ({ type: 'text', text: value }));
  if (turn.role === 'toolResult') {
    return {
      ...common,
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: turn.callId,
            is_error: turn.error,
            content: text,
          },
        ],
      },
      toolUseResult: text,
    };
  }
  if (turn.role === 'summary')
    return {
      ...common,
      type: 'system',
      subtype: 'compact_boundary',
      content: turn.text.join('\n'),
    };
  const calls =
    turn.calls?.map((call) => {
      const tool = projectTool(call.name, call.arguments, 'claude', source.cwd);
      return { type: 'tool_use', id: call.id, name: tool.name, input: tool.input };
    }) ?? [];
  return {
    ...common,
    type: turn.role,
    message: { role: turn.role, content: [...text, ...calls] },
  };
}

function rolloutRows(source: Source, turn: Turn) {
  const wrap = (payload: object) => ({ timestamp: turn.at, type: 'response_item', payload });
  if (turn.role === 'summary')
    return [
      {
        timestamp: turn.at,
        type: 'compacted',
        payload: { message: turn.text.join('\n') },
      },
    ];
  if (turn.role === 'toolResult')
    return [
      wrap({
        type: 'function_call_output',
        call_id: turn.callId,
        output: turn.text.join('\n'),
      }),
    ];
  const items = [];
  if (turn.text.length)
    items.push(
      wrap({
        type: 'message',
        role: turn.role,
        content: turn.text.map((text) => ({
          type: turn.role === 'user' ? 'input_text' : 'output_text',
          text,
        })),
      }),
    );
  for (const call of turn.calls ?? []) {
    const tool = projectTool(call.name, call.arguments, 'codex', source.cwd);
    items.push(
      wrap({
        type: 'function_call',
        name: tool.name,
        arguments: JSON.stringify(tool.input),
        call_id: call.id,
      }),
    );
  }
  return items;
}

function rolloutHeader(source: Source) {
  const timestamp = new Date(source.messages[0]?.timestamp ?? Date.now()).toISOString();
  return {
    type: 'session_meta',
    timestamp,
    payload: {
      id: source.id,
      cwd: source.cwd,
      timestamp,
      originator: 'nisyro',
      source: 'desktop',
    },
  };
}

const maxBytes = 2 * 1024 * 1024;

function serialize(source: Source, format: Format) {
  const header = format === 'codex' ? JSON.stringify(rolloutHeader(source)) + '\n' : '';
  let bytes = Buffer.byteLength(header);
  const blocks: string[] = [];
  let parent: string | null = null;
  for (let index = 0; index < source.messages.length; index++) {
    const turn = normalized(source.messages[index]!);
    if (!turn) continue;
    let chunk: string;
    let nextParent: string | null = null;
    if (format === 'claude') {
      const row = claudeRow(source, turn, index, parent);
      nextParent = row.uuid;
      chunk = JSON.stringify(row) + '\n';
    } else
      chunk = rolloutRows(source, turn)
        .map((row) => JSON.stringify(row) + '\n')
        .join('');
    const size = Buffer.byteLength(chunk);
    if (size > maxBytes - Buffer.byteLength(header)) continue;
    parent = nextParent;
    blocks.push(chunk);
    bytes += size;
    while (bytes > maxBytes && blocks.length) bytes -= Buffer.byteLength(blocks.shift()!);
  }
  if (format === 'claude' && blocks.length) {
    const first = JSON.parse(blocks[0]!);
    blocks[0] = JSON.stringify({ ...first, parentUuid: null }) + '\n';
  }
  return header + blocks.join('');
}

export class HookTranscripts {
  private readonly projections = new Map<
    Format,
    Promise<{ current: string | null; parent?: string | null }>
  >();
  constructor(
    private readonly source: TranscriptSource | undefined,
    private readonly artifacts: HookArtifacts,
  ) {}

  private async write(source: Source, format: Format, owner: string) {
    const text = serialize(source, format);
    if (!text) return null;
    return this.artifacts.transcript(format + '-' + owner, text);
  }

  private async materialize(format: Format) {
    if (!this.source) return { current: null };
    const { current, parent } = this.source;
    const own = await this.write(current, format, 'current');
    if (!parent) return { current: own };
    return { current: own, parent: await this.write(parent, format, 'parent') };
  }

  async paths(format: Format) {
    let result = this.projections.get(format);
    if (!result) {
      result = this.materialize(format);
      this.projections.set(format, result);
    }
    return result;
  }
}
