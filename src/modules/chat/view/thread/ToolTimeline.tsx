import { t as i18nT } from '../../../../core/protocol/i18n';
import { useChatDisplay } from '../display-settings';
import {
  CodeBracketIcon,
  ClipboardDocumentCheckIcon,
  CommandLineIcon,
  DocumentMagnifyingGlassIcon,
  DocumentPlusIcon,
  DocumentTextIcon,
  FlagIcon,
  FolderOpenIcon,
  GlobeAltIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  QuestionMarkCircleIcon,
  SquaresPlusIcon,
  UserGroupIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import { useState, type ReactNode } from 'react';
import type {
  AgentToolResult,
  SubagentDetails,
  TaskNoticeDetails,
  WorkspaceChat,
} from '../../../../core/protocol/agent';
import { Reasoning, useReasoningSnippet } from '../../../../ui/agent/Reasoning';
import { ToolGroup, ToolStep, type ToolStepStatus } from '../../../../ui/agent/Tool';
import { Trace, TraceDisclosure } from '../../../../ui/agent/Trace';
import { Button } from '../../../../ui/Button';
import { useChatTabSource } from '../ChatSource';
import { useConnectorCatalog, type ConnectorApp } from '../../../connectors/view';
import { connectorStep, isConnectorTool } from '../composer/connector-steps';
import { ChatMarkdown } from './Markdown';
import { openSubagent, ToolBody, toolEdits } from './ToolViews';

export type ChatParts = (
  | NonNullable<WorkspaceChat['messages'][number]['parts']>[number]
  | { type: 'task'; task: TaskNoticeDetails; text: string }
)[];

type Part = ChatParts[number];
type TraceBlock = { key: number; part: Part };

const verbs: Record<string, { doing: string; done: string; noun: string }> = {
  run_code: { doing: 'chat.running_program', done: 'chat.run_program', noun: 'chat.times' },
  save_run_code_script: {
    doing: 'chat.saving_script',
    done: 'chat.save_script',
    noun: 'chat.scripts',
  },
  read: { doing: 'chat.reading', done: 'chat.read', noun: 'chat.files' },
  write: { doing: 'chat.writing', done: 'chat.write', noun: 'chat.files' },
  edit: { doing: 'chat.editing', done: 'chat.edit', noun: 'chat.files' },
  bash: { doing: 'chat.running', done: 'chat.run', noun: 'chat.command_2' },
  command: { doing: 'chat.running', done: 'chat.run', noun: 'chat.command_2' },
  grep: { doing: 'chat.searching', done: 'chat.search', noun: 'chat.times' },
  find: { doing: 'chat.looking_for', done: 'chat.find', noun: 'chat.times' },
  ls: { doing: 'chat.viewing', done: 'chat.view', noun: 'chat.directories' },
  web_search: {
    doing: 'chat.searching_the_web',
    done: 'chat.search_the_web_2',
    noun: 'chat.times',
  },
  web_fetch: { doing: 'chat.reading_web_page', done: 'chat.read_web_pages', noun: 'chat.a' },
  mkdir: { doing: 'chat.creating_directory', done: 'chat.create_folder', noun: 'chat.directories' },
  delete: { doing: 'chat.deleting', done: 'chat.delete', noun: 'chat.files' },
  download_file: { doing: 'chat.downloading', done: 'chat.download', noun: 'chat.files' },
  session_read: { doing: 'chat.reading_session', done: 'chat.read_session', noun: 'chat.times' },
  session_search: {
    doing: 'chat.searching_for_conversation',
    done: 'chat.search_session',
    noun: 'chat.times',
  },
  nisyro: {
    doing: 'chat.running_nisyro_operation',
    done: 'chat.run_nisyro_actions',
    noun: 'chat.times',
  },
  task_list: {
    doing: 'chat.viewing_background_tasks',
    done: 'chat.view_background_tasks',
    noun: 'chat.times',
  },
  task_output: {
    doing: 'chat.reading_task_output',
    done: 'chat.read_task_output',
    noun: 'chat.times',
  },
  task_stop: { doing: 'chat.stopping_task', done: 'chat.stop_task', noun: 'chat.times' },
  task: { doing: 'chat.sub_agent_is_processing', done: 'chat.sub_agent', noun: 'chat.tasks' },
  ask_user: { doing: 'chat.inquiring', done: 'chat.question', noun: 'chat.times' },
  todo_write: { doing: 'chat.todo_updating', done: 'chat.todo_updated', noun: 'chat.times' },
  todo_read: { doing: 'chat.todo_reading', done: 'chat.todo_read', noun: 'chat.times' },
  get_goal: { doing: 'chat.viewing_target', done: 'chat.view_goals', noun: 'chat.times' },
  update_goal: { doing: 'chat.updating_target', done: 'chat.update_target', noun: 'chat.times' },
  exit_plan_mode: {
    doing: 'chat.awaiting_plan_review',
    done: 'chat.submit_plan',
    noun: 'chat.times',
  },
};

function verbOf(name: string) {
  if (isConnectorTool(name))
    return {
      doing: i18nT('chat.connector_in_use'),
      done: i18nT('chat.use_connectors'),
      noun: i18nT('chat.times'),
    };
  const verb = verbs[name];
  if (verb)
    return {
      doing: i18nT(verb.doing),
      done: i18nT(verb.done),
      noun: i18nT(verb.noun),
    };
  return {
    doing: i18nT('chat.calling', { value0: name }),
    done: i18nT('chat.call', { value0: name }),
    noun: i18nT('chat.times'),
  };
}

const icons: Record<string, ReactNode> = {
  run_code: <CodeBracketIcon className="size-4" />,
  read: <DocumentTextIcon className="size-4" />,
  write: <DocumentPlusIcon className="size-4" />,
  edit: <PencilSquareIcon className="size-4" />,
  bash: <CommandLineIcon className="size-4" />,
  command: <CommandLineIcon className="size-4" />,
  grep: <MagnifyingGlassIcon className="size-4" />,
  find: <DocumentMagnifyingGlassIcon className="size-4" />,
  ls: <FolderOpenIcon className="size-4" />,
  web_search: <GlobeAltIcon className="size-4" />,
  web_fetch: <LinkIcon className="size-4" />,
  task: <UserGroupIcon className="size-4" />,
  ask_user: <QuestionMarkCircleIcon className="size-4" />,
  todo_write: <ClipboardDocumentCheckIcon className="size-4" />,
  todo_read: <ClipboardDocumentCheckIcon className="size-4" />,
  get_goal: <FlagIcon className="size-4" />,
  update_goal: <FlagIcon className="size-4" />,
  exit_plan_mode: <DocumentTextIcon className="size-4" />,
};
const connectorIcon = <SquaresPlusIcon className="size-4" />;
const toolIcon = <WrenchScrewdriverIcon className="size-4" />;

function iconOf(name: string) {
  if (name.startsWith('mcp_')) return connectorIcon;
  return icons[name] ?? toolIcon;
}

function basename(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

type ProgramCall = {
  id: string;
  name: string;
  arguments?: unknown;
  status: 'ok' | 'error' | 'unfinished';
  error?: string;
};

function programCalls(result: AgentToolResult) {
  return (result.output?.details as { calls?: ProgramCall[] } | undefined)?.calls ?? [];
}

function stepTarget(result: AgentToolResult): { short: string; full: string } {
  const input = (result.input ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '');
  switch (result.name) {
    case 'run_code': {
      const calls = programCalls(result);
      const failures = calls.filter((call) => call.status === 'error').length;
      const target =
        [
          text('description') || text('path'),
          calls.length && i18nT('chat.calls', { value0: calls.length }),
          failures && i18nT('chat.failures', { value0: failures }),
        ]
          .filter(Boolean)
          .join(' · ') || 'QuickJS';
      return { short: target, full: target };
    }
    case 'read':
    case 'write':
    case 'edit':
    case 'delete':
    case 'mkdir':
    case 'ls': {
      const path = text('path');
      return { short: basename(path) || '.', full: path };
    }
    case 'bash':
    case 'nisyro':
    case 'command': {
      const command = text('command');
      return { short: command.split('\n')[0]!, full: command };
    }
    case 'grep':
    case 'find':
      return { short: text('pattern'), full: text('pattern') };
    case 'task':
      return { short: text('description'), full: text('prompt') };
    default: {
      const value =
        [
          text('query'),
          text('url'),
          text('path'),
          text('name'),
          text('sessionId'),
          text('taskId'),
        ].find(Boolean) ?? '';
      return { short: value, full: value };
    }
  }
}

function editStat(result: AgentToolResult): { added: number; deleted: number } | undefined {
  if (result.name !== 'edit') return undefined;
  const edits = toolEdits(result);
  if (!edits.length) return undefined;
  const lines = (value = '') => (value ? value.split('\n').length : 0);
  return edits.reduce(
    (total, edit) => ({
      added: total.added + lines(edit.newText),
      deleted: total.deleted + lines(edit.oldText),
    }),
    { added: 0, deleted: 0 },
  );
}

function describeStep(result: AgentToolResult, catalog: readonly ConnectorApp[]) {
  const step = isConnectorTool(result.name)
    ? connectorStep(result.name, result.input, catalog)
    : undefined;
  return {
    step,
    verb: step ?? verbOf(result.name),
    target: step ? { short: step.target, full: step.target } : stepTarget(result),
  };
}

function ChatToolStep({ result, live }: { result: AgentToolResult; live: boolean }) {
  const failed = Boolean(result.output?.isError);
  const status: ToolStepStatus =
    live && result.finishedAt === undefined
      ? 'running'
      : failed
        ? 'error'
        : !live && result.finishedAt === undefined
          ? 'interrupted'
          : 'done';
  const calls = result.name === 'run_code' ? programCalls(result) : [];
  const previews = (result.output?.details as { previews?: Record<string, string> } | undefined)
    ?.previews;
  const catalog =
    useConnectorCatalog(
      isConnectorTool(result.name) || calls.some((call) => isConnectorTool(call.name)),
    ).data ?? [];
  const { step, verb, target } = describeStep(result, catalog);
  const subagentTool =
    status === 'running' && result.name === 'task'
      ? (result.output?.details as SubagentDetails | undefined)?.tool
      : undefined;
  return (
    <ToolStep
      icon={
        step?.apps.length === 1 ? (
          <img
            alt=""
            className="size-4 rounded-full bg-on-media object-contain p-px"
            loading="lazy"
            src={step.apps[0]!.logo}
          />
        ) : (
          iconOf(result.name)
        )
      }
      label={status === 'running' ? verb.doing : verb.done}
      progress={
        subagentTool && {
          text: `· ${verbOf(subagentTool.name).doing} ${subagentTool.target}`,
          title: subagentTool.target,
        }
      }
      stats={editStat(result)}
      status={status}
      target={{
        text: target.short,
        title: target.full,
        mono: ['bash', 'command', 'grep', 'find'].includes(result.name),
      }}
    >
      {result.name === 'run_code' && (
        <ol className="space-y-1 text-ui-chat-body text-ink-2">
          {calls.map((call) => {
            const { target, verb } = describeStep(
              { id: call.id, name: call.name, input: call.arguments },
              catalog,
            );
            const pending = call.status === 'unfinished';
            const preview = previews?.[call.id];
            const head = (
              <>
                <span className="shrink-0">
                  {pending && status === 'running' ? verb.doing : verb.done}
                </span>
                <span className="min-w-0 truncate font-mono" title={target.full}>
                  {call.arguments ? target.full : i18nT('chat.the_parameter_is_too')}
                  {call.status === 'error' && (
                    <span className="text-danger"> · {call.error || i18nT('chat.failed')}</span>
                  )}
                  {pending && status !== 'running' && i18nT('chat.interrupted')}
                </span>
              </>
            );

            return (
              <li key={call.id}>
                {preview ? (
                  <TraceDisclosure icon={iconOf(call.name)} head={head}>
                    <pre className="max-h-64 overflow-auto break-words whitespace-pre-wrap font-mono">
                      {preview}
                    </pre>
                  </TraceDisclosure>
                ) : (
                  <div className="flex items-center gap-2">
                    <span aria-hidden="true" className="shrink-0">
                      {iconOf(call.name)}
                    </span>
                    {head}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <ToolBody failed={failed} result={result} />
    </ToolStep>
  );
}

export function TaskNoticeStep({
  task,
  text,
  standalone = false,
}: {
  task: TaskNoticeDetails;
  text: string;
  standalone?: boolean;
}) {
  const { navigate } = useChatTabSource();
  return (
    <ToolStep
      icon={iconOf(task.kind === 'bash' ? 'bash' : 'task')}
      label={i18nT('chat.background_task', {
        value0:
          task.status === 'stopped'
            ? i18nT('chat.stopped')
            : task.status === 'completed'
              ? i18nT('chat.completed')
              : '',
      })}
      status={task.status === 'failed' ? 'error' : 'done'}
      target={{ text: task.label, title: task.label, mono: task.kind === 'bash' }}
      progress={{
        keepVisible: standalone,
        text: `${formatDuration(task.durationMs)}${task.status === 'failed' && task.exitCode !== undefined ? i18nT('chat.exit_code', { value0: task.exitCode }) : ''}`,
      }}
    >
      <ChatMarkdown mode="static">{text}</ChatMarkdown>
      {task.kind === 'subagent' && (
        <Button variant="ghost" onClick={() => void openSubagent(task.taskId, navigate)}>
          {i18nT('chat.open_subagent_chat')}
        </Button>
      )}
    </ToolStep>
  );
}

function summarize(results: AgentToolResult[]): string {
  const counts = new Map<string, { noun: string; count: number }>();
  for (const result of results) {
    const { done, noun } = verbOf(result.name);
    counts.set(done, { noun, count: (counts.get(done)?.count ?? 0) + 1 });
  }
  return [...counts].map(([done, { noun, count }]) => `${done} ${count} ${noun}`).join('，');
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return i18nT('chat.seconds', { value0: seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return i18nT('chat.minutes_seconds', { value0: minutes, value1: seconds % 60 });
  return i18nT('chat.hours_minutes', {
    value0: Math.floor(minutes / 60),
    value1: minutes % 60,
  });
}

export function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [
    hours && i18nT('chat.time', { value0: hours }),
    (hours || minutes) && i18nT('chat.points', { value0: minutes }),
    i18nT('chat.seconds', { value0: seconds % 60 }),
  ]
    .filter(Boolean)
    .join(' ');
}

function ChatToolGroup({ results, live }: { results: AgentToolResult[]; live: boolean }) {
  const flat = live || results.length === 1;
  const first = iconOf(results[0]!.name);
  return (
    <ToolGroup
      icon={results.every((result) => iconOf(result.name) === first) ? first : toolIcon}
      failed={results.some((result) => result.output?.isError)}
      summary={flat ? undefined : summarize(results)}
    >
      {results.map((result) => (
        <ChatToolStep key={result.id} live={live} result={result} />
      ))}
    </ToolGroup>
  );
}

function CurrentStepLabel({ result }: { result: AgentToolResult }) {
  const catalog = useConnectorCatalog(isConnectorTool(result.name)).data ?? [];
  const { verb, target } = describeStep(result, catalog);
  return <>{`${result.finishedAt === undefined ? verb.doing : verb.done} ${target.short}`}</>;
}

const liveSectionLimit = 8;

function traceText(text: string): string {
  return text
    .replace(/`command`|\bcommand\b/g, i18nT('chat.command'))
    .replace(/`run_code`|\brun_code\b/g, i18nT('chat.run_program'));
}

export function ReplyTrace({
  parts,
  live,
  complete = !live,
  startedAt,
  durationMs,
  renderText,
}: {
  parts: ChatParts;
  live: boolean;
  complete?: boolean;
  startedAt?: number;
  durationMs: number;
  renderText?: (text: string, streaming: boolean, last: boolean) => ReactNode;
}) {
  const blocks: TraceBlock[] = [];
  parts.forEach((part, index) => {
    if (part.type === 'tools' ? part.results.length === 0 : !part.text.trim()) return;
    const last = blocks.at(-1)?.part;
    if (part.type === 'tools' && last?.type === 'tools') {
      blocks[blocks.length - 1] = {
        key: blocks.at(-1)!.key,
        part: { type: 'tools', results: [...last.results, ...part.results] },
      };
    } else blocks.push({ key: index, part });
  });
  const renderReply = (text: string, key: number) => {
    const last = key === blocks.at(-1)?.key;
    const reply = last ? text : traceText(text);
    return (
      <div
        data-assistant-body
        className="my-3 min-w-0 text-ui-chat-body leading-6.5 text-ink first:mt-0 [&_p+p]:mt-5"
      >
        {renderText ? (
          renderText(reply, live && last, last)
        ) : (
          <ChatMarkdown animated={false}>{reply}</ChatMarkdown>
        )}
      </div>
    );
  };
  if (!live)
    return (
      <ReplyTraceSection
        blocks={blocks}
        complete={complete}
        durationMs={durationMs}
        renderReply={renderReply}
      />
    );

  const sections: ReactNode[] = [];
  let firstBlock = 0;
  let sectionStartedAt = startedAt;
  let sectionFinishedAt: number | undefined;
  for (const [index, block] of blocks.entries()) {
    const { key, part } = block;
    if (part.type === 'text') {
      sections.push(
        <ReplyTraceSection
          key={key}
          blocks={blocks.slice(firstBlock, index + 1)}
          durationMs={
            sectionStartedAt !== undefined && sectionFinishedAt !== undefined
              ? Math.max(0, sectionFinishedAt - sectionStartedAt)
              : 0
          }
          renderReply={renderReply}
        />,
      );
      firstBlock = index + 1;
      sectionStartedAt = sectionFinishedAt;
      sectionFinishedAt = undefined;
    } else {
      for (const step of part.type === 'tools'
        ? part.results
        : part.type === 'reasoning'
          ? [part]
          : []) {
        if (sectionStartedAt === undefined) sectionStartedAt = step.startedAt;
        if (step.finishedAt !== undefined)
          sectionFinishedAt = Math.max(sectionFinishedAt ?? step.finishedAt, step.finishedAt);
      }
    }
  }
  return (
    <>
      {sections.length > liveSectionLimit && (
        <TraceDisclosure
          head={i18nT('chat.view_older_segment_replies', {
            value0: sections.length - liveSectionLimit,
          })}
        >
          {sections.slice(0, -liveSectionLimit)}
        </TraceDisclosure>
      )}
      {sections.slice(-liveSectionLimit)}
      <ReplyTraceSection
        key={`running:${firstBlock}`}
        blocks={blocks.slice(firstBlock)}
        live
        startedAt={sectionStartedAt}
        renderReply={renderReply}
      />
    </>
  );
}

function ReplyTraceSection({
  blocks,
  durationMs = 0,
  live = false,
  complete = !live,
  startedAt,
  renderReply,
}: {
  blocks: TraceBlock[];
  durationMs?: number;
  live?: boolean;
  complete?: boolean;
  startedAt?: number;
  renderReply: (text: string, key: number) => ReactNode;
}) {
  const expandTrace = useChatDisplay((state) => state.expandTrace);
  const [mountedAt] = useState(Date.now);
  const lastIndex = blocks.length - 1;
  const current = live ? blocks[lastIndex]?.part : undefined;
  const currentResult = current?.type === 'tools' ? current.results.at(-1) : undefined;
  const reasoningSnippet = useReasoningSnippet(
    live && current?.type === 'reasoning' ? traceText(current.text) : undefined,
    current?.type === 'reasoning' && current.finishedAt !== undefined,
  );
  const currentLabel = currentResult ? (
    <CurrentStepLabel result={currentResult} />
  ) : reasoningSnippet ? (
    reasoningSnippet
  ) : (
    'Thinking'
  );

  const renderBlock = ({ part, key }: TraceBlock, index: number) => {
    const blockLive = live && index === lastIndex;
    if (part.type === 'text') return renderReply(part.text, key);
    if (part.type === 'task') return <TaskNoticeStep task={part.task} text={part.text} />;
    if (part.type === 'reasoning')
      return (
        <Reasoning
          label={
            part.startedAt !== undefined && part.finishedAt !== undefined
              ? `Thought for ${Math.floor(Math.max(0, part.finishedAt - part.startedAt) / 1000)}s`
              : 'Thought'
          }
          streaming={blockLive && part.finishedAt === undefined}
        >
          {traceText(part.text)}
        </Reasoning>
      );

    return <ChatToolGroup live={blockLive} results={part.results} />;
  };
  const foldable = complete && blocks.length > 1 && blocks[lastIndex]!.part.type === 'text';
  const duration = durationMs > 0 ? formatDuration(durationMs) : null;
  const hasTools = blocks.some(({ part }) => part.type === 'tools' || part.type === 'task');
  const foldLabel = duration
    ? `${hasTools ? i18nT('chat.processed') : i18nT('chat.thinking_about_it')} ${duration}`
    : hasTools
      ? i18nT('chat.processed_2')
      : i18nT('chat.have_thought');

  return (
    <Trace
      defaultExpanded={expandTrace}
      blocks={blocks.map((block, index) => ({
        key: block.key,
        node: renderBlock(block, index),
        reply: block.part.type === 'text',
      }))}
      foldLabel={foldable ? foldLabel : undefined}
      running={
        live
          ? {
              current: currentLabel,
              startedAt: startedAt ?? mountedAt,
              keepLast: false,
              formatElapsed,
            }
          : undefined
      }
    />
  );
}
