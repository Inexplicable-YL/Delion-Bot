import { t as i18nT } from '../../../../core/protocol/i18n';
import { Suspense } from 'react';
import type { AgentToolResult, SubagentDetails } from '../../../../core/protocol/agent';
import {
  CodeBracketIcon as CodeXml,
  CommandLineIcon as Terminal,
} from '@heroicons/react/24/outline';
import { PlainLines, ToolCard } from '../../../../ui/agent/ToolCard';
import { openLightbox } from '../../../../ui/Lightbox';
import { SubagentCard } from '../../../../ui/agent/Task';
import { CodeFileCard, EditDiffCard } from '../../../review/view';
import { agentClient } from '../client';
import type { Navigate } from '../../../../app/module';
import { useChatTabSource } from '../ChatSource';
import { useSessions } from '../session/sessions';
import { ChatMarkdown } from './Markdown';

function Caption({ children }: { children: React.ReactNode }) {
  return <p className="text-ui-chat-body text-ink-2">{children}</p>;
}

type ViewProps = { result: AgentToolResult; failed: boolean };

function outputText(result: AgentToolResult): string {
  return result.output?.text ?? '';
}

function CommandView({ result, failed }: ViewProps) {
  const command = (result.input as { command?: string } | null)?.command ?? '';
  const stdout = outputText(result);
  if (!command && !stdout) return null;
  const lines = [
    ...(command ? [`$ ${command.split('\n')[0]!}`, ...command.split('\n').slice(1)] : []),
    ...(command && stdout ? [''] : []),
    ...(stdout ? stdout.split('\n') : []),
  ];

  return (
    <div className="mb-1 mt-1 min-w-0 space-y-1.5">
      <ToolCard
        bodyClassName="max-h-64 overflow-y-auto"
        copyText={`${command}${command && stdout ? '\n\n' : ''}${stdout}`}
        failed={failed}
        icon={<Terminal aria-hidden className="size-4 shrink-0 text-ink-2" />}
        title={i18nT('chat.command')}
      >
        <PlainLines lines={lines} />
      </ToolCard>
    </div>
  );
}

function ReadView({ result, title, failed }: ViewProps & { title: string }) {
  const text = outputText(result);
  if (!text) return null;
  return (
    <Suspense fallback={null}>
      <div className="mb-1 mt-1 min-w-0 space-y-1.5">
        <CodeFileCard content={text} failed={failed} path={title} />
      </div>
    </Suspense>
  );
}

function TextView({ result, title, failed }: ViewProps & { title: string }) {
  const text = outputText(result);
  if (!text) return null;
  return (
    <div className="mb-1 mt-1 min-w-0 space-y-1.5">
      <ToolCard
        bodyClassName="max-h-80 overflow-y-auto"
        copyText={text}
        failed={failed}
        icon={<CodeXml aria-hidden className="size-4 shrink-0 text-ink-2" />}
        title={title}
      >
        <PlainLines lines={text.split('\n')} />
      </ToolCard>
    </div>
  );
}

function ImageView({ result }: ViewProps) {
  const image = result.output?.image;
  if (!image) return null;
  const path = (result.input as { path?: string } | null)?.path ?? '';
  const src = `data:${image.mimeType};base64,${image.data}`;
  return (
    <div className="mb-1 mt-1 min-w-0">
      <img
        alt={path}
        className="max-h-80 w-auto max-w-full cursor-zoom-in rounded-card border border-line bg-surface object-contain"
        onClick={() => openLightbox(src, path)}
        src={src}
        title={path || undefined}
      />
    </div>
  );
}

function WriteView({ result, failed }: ViewProps) {
  const input = result.input as { path?: string; content?: string } | null;
  const text = input?.content ?? '';
  return (
    <Suspense fallback={null}>
      <div className="mb-1 mt-1 min-w-0 space-y-1.5">
        {text ? (
          <CodeFileCard content={text} failed={failed} path={input?.path ?? ''} />
        ) : (
          <Caption>{i18nT('chat.empty_file')}</Caption>
        )}
      </div>
    </Suspense>
  );
}

export function toolEdits(result: AgentToolResult) {
  const input = result.input as {
    oldText?: string;
    newText?: string;
    edits?: { oldText?: string; newText?: string }[];
  } | null;
  return (input?.edits ?? (input ? [input] : [])).filter(
    (edit) => edit.oldText !== undefined && edit.newText !== undefined,
  );
}

function EditView({ result, failed }: ViewProps) {
  const input = result.input as { path?: string } | null;
  const edits = toolEdits(result);
  if (!edits.length) return null;
  return (
    <Suspense fallback={null}>
      <div className="mb-1 mt-1 min-w-0 space-y-1.5">
        {edits.map((edit, index) => (
          <EditDiffCard
            failed={failed}
            key={index}
            newText={edit.newText!}
            oldText={edit.oldText!}
            path={input?.path ?? ''}
          />
        ))}
      </div>
    </Suspense>
  );
}

export async function openSubagent(taskId: string, navigate: Navigate) {
  const chat = await agentClient['open-session']({ sessionId: taskId });
  useSessions.getState().putChat(taskId, chat);
  navigate({ page: 'chat', projectId: chat.projectId, sessionId: taskId });
}

function SubagentView({ result }: ViewProps) {
  const { navigate } = useChatTabSource();
  const details = result.output?.details as SubagentDetails | undefined;
  const prompt = (result.input as { prompt?: string } | null)?.prompt ?? '';
  return (
    <SubagentCard
      footer={
        details && {
          text: details.background
            ? i18nT('chat.run_in_the_background')
            : i18nT('chat.steps_total', { value0: details.steps }),
          onOpen: () => void openSubagent(details.taskId, navigate),
        }
      }
      prompt={prompt}
      reply={details?.reply && <ChatMarkdown animated={false}>{details.reply}</ChatMarkdown>}
    />
  );
}

function GenericView({ result, failed }: ViewProps) {
  const input = result.input;
  const entries =
    input && typeof input === 'object' ? Object.entries(input as Record<string, unknown>) : [];
  const text = outputText(result);
  return (
    <div className="mb-1 mt-1 min-w-0 space-y-1">
      {entries.map(([key, value]) => (
        <p key={key} className="break-words text-ui-chat-body">
          <span className="text-ink-2">{key}: </span>
          <span className="text-ink-2">
            {typeof value === 'string' ? value : JSON.stringify(value)}
          </span>
        </p>
      ))}
      {text && (
        <ToolCard
          bodyClassName="max-h-64 overflow-y-auto"
          copyText={text}
          failed={failed}
          icon={<CodeXml aria-hidden className="size-4 shrink-0 text-ink-2" />}
          title={result.name}
        >
          <PlainLines lines={text.split('\n')} />
        </ToolCard>
      )}
    </div>
  );
}

function ToolView({ result, failed }: ViewProps) {
  const input = (result.input ?? {}) as Record<string, unknown>;
  const str = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '');
  switch (result.name) {
    case 'run_code': {
      const code = str('path')
        ? JSON.stringify({ path: str('path'), args: input.args }, null, 2)
        : str('code');
      return (
        <>
          <ToolCard
            title={str('path') ? i18nT('chat.scripts_and_parameters') : 'JavaScript'}
            icon={<CodeXml aria-hidden className="size-4 shrink-0 text-ink-2" />}
            copyText={code}
            bodyClassName="max-h-64 overflow-y-auto"
          >
            <PlainLines lines={code.split('\n')} />
          </ToolCard>
          {outputText(result) && (
            <TextView
              result={result}
              failed={failed}
              title={failed ? i18nT('chat.program_error') : i18nT('chat.return_results')}
            />
          )}
        </>
      );
    }
    case 'exit_plan_mode':
      return (
        <div className="min-w-0 space-y-1.5">
          <ChatMarkdown animated={false}>{str('plan')}</ChatMarkdown>
          {failed && <p className="text-ui-chat-body text-ink-2">{outputText(result)}</p>}
        </div>
      );

    case 'bash':
    case 'command':
      return <CommandView failed={failed} result={result} />;
    case 'write':
      return <WriteView failed={failed} result={result} />;
    case 'edit':
      return <EditView failed={failed} result={result} />;
    case 'read':
      return result.output?.image ? (
        <ImageView failed={failed} result={result} />
      ) : (
        <ReadView failed={failed} result={result} title={str('path')} />
      );

    case 'ls':
      return <TextView failed={failed} result={result} title={str('path') || '.'} />;
    case 'grep':
    case 'find':
      return <TextView failed={failed} result={result} title={str('pattern')} />;
    case 'task':
      return <SubagentView failed={failed} result={result} />;
    default:
      return <GenericView failed={failed} result={result} />;
  }
}

export function ToolBody({
  result,
  failed = false,
}: {
  result: AgentToolResult;
  failed?: boolean;
}) {
  const reasonOutsideBlock =
    failed &&
    (result.name === 'write' ||
      result.name === 'edit' ||
      result.name === 'task' ||
      !outputText(result));
  return (
    <>
      {reasonOutsideBlock && (
        <p className="mb-1.5 break-words whitespace-pre-wrap text-ui-chat-body text-ink-2">
          {outputText(result) || i18nT('chat.the_tool_did_not')}
        </p>
      )}
      <ToolView failed={failed} result={result} />
    </>
  );
}
