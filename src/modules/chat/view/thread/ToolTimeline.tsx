import { useChatDisplay } from '../display-settings';
import {
  CodeBracketIcon,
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
  run_code: { doing: '正在运行程序', done: '运行程序', noun: '次' },
  save_run_code_script: { doing: '正在保存脚本', done: '保存脚本', noun: '个脚本' },
  read: { doing: '正在读取', done: '读取', noun: '个文件' },
  write: { doing: '正在写入', done: '写入', noun: '个文件' },
  edit: { doing: '正在编辑', done: '编辑', noun: '个文件' },
  bash: { doing: '正在运行', done: '运行', noun: '条命令' },
  command: { doing: '正在运行', done: '运行', noun: '条命令' },
  grep: { doing: '正在搜索', done: '搜索', noun: '次' },
  find: { doing: '正在查找', done: '查找', noun: '次' },
  ls: { doing: '正在查看', done: '查看', noun: '个目录' },
  web_search: { doing: '正在搜索网页', done: '搜索网页', noun: '次' },
  web_fetch: { doing: '正在读取网页', done: '读取网页', noun: '个' },
  mkdir: { doing: '正在创建目录', done: '创建目录', noun: '个目录' },
  delete: { doing: '正在删除', done: '删除', noun: '个文件' },
  download_file: { doing: '正在下载', done: '下载', noun: '个文件' },
  session_read: { doing: '正在读取会话', done: '读取会话', noun: '次' },
  session_search: { doing: '正在搜索会话', done: '搜索会话', noun: '次' },
  delion: { doing: '正在运行 Delion 操作', done: '运行 Delion 操作', noun: '次' },
  task_list: { doing: '正在查看后台任务', done: '查看后台任务', noun: '次' },
  task_output: { doing: '正在读取任务输出', done: '读取任务输出', noun: '次' },
  task_stop: { doing: '正在停止任务', done: '停止任务', noun: '次' },
  task: { doing: '子 Agent 正在处理', done: '子 Agent', noun: '个任务' },
  ask_user: { doing: '正在询问', done: '询问', noun: '次' },
  get_goal: { doing: '正在查看目标', done: '查看目标', noun: '次' },
  update_goal: { doing: '正在更新目标', done: '更新目标', noun: '次' },
  exit_plan_mode: { doing: '等待计划审核', done: '提交计划', noun: '次' },
};

function verbOf(name: string) {
  if (isConnectorTool(name)) return { doing: '正在使用连接器', done: '使用连接器', noun: '次' };
  return verbs[name] ?? { doing: `正在调用 ${name}`, done: `调用 ${name}`, noun: '次' };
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
          calls.length && `${calls.length} 次调用`,
          failures && `${failures} 次失败`,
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
    case 'delion':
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
                  {call.arguments ? target.full : '参数过长，已省略'}
                  {call.status === 'error' && (
                    <span className="text-danger"> · {call.error || '失败'}</span>
                  )}
                  {pending && status !== 'running' && ' · 已中断'}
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
      label={`后台任务${task.status === 'stopped' ? '已停止' : task.status === 'completed' ? '已完成' : ''}`}
      status={task.status === 'failed' ? 'error' : 'done'}
      target={{ text: task.label, title: task.label, mono: task.kind === 'bash' }}
      progress={{
        keepVisible: standalone,
        text: `${formatDuration(task.durationMs)}${task.status === 'failed' && task.exitCode !== undefined ? ` · 退出码 ${task.exitCode}` : ''}`,
      }}
    >
      <ChatMarkdown mode="static">{text}</ChatMarkdown>
      {task.kind === 'subagent' && (
        <Button variant="ghost" onClick={() => void openSubagent(task.taskId, navigate)}>
          打开子会话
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
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

export function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [hours && `${hours} 时`, (hours || minutes) && `${minutes} 分`, `${seconds % 60} 秒`]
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
    .replace(/`command`|\bcommand\b/g, '命令')
    .replace(/`run_code`|\brun_code\b/g, '运行程序');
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
        <TraceDisclosure head={`查看更早的 ${sections.length - liveSectionLimit} 段回复`}>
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
    ? `${hasTools ? '处理了' : '思考了'} ${duration}`
    : hasTools
      ? '已处理'
      : '已思考';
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
