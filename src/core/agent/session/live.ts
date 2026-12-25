import { existsSync } from 'node:fs';
import type { AgentSession, SessionEntry } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { RequestView } from '../context/request-prefix';
import type {
  AgentToolResult,
  ChatAskInput,
  ContextUsageView,
  SessionGoal,
  WorkspaceChat,
} from '../../protocol/agent';
import type { Goal } from '../goal/goal-budget';
import type { TaskNotice } from '../tasks/tasks';
import type { ReplyStream } from './stream';
import { resolveModel } from '../model/model-runtime';
import { modelChoice, requirePiSync, row } from './store';
import { sessionTurnRecords, type TurnRecord } from './turns';
import type { SessionNotice } from '../hooks/display';
import { verifySessionFile } from './integrity/check';
import type { SessionHooks } from '../hooks/runner';

export interface Live {
  hooks?: SessionHooks;
  requestView?: RequestView;
  questionTimer?: NodeJS.Timeout;
  goal?: Goal;
  goalClock?: { at: number; timer?: NodeJS.Timeout };
  goalTasks?: Map<string, number>;
  goalBlocker?: { key: string; round: number; consecutive: number };
  readOnly?: boolean;
  session: AgentSession;
  cwd: string;
  providerId: string;
  run?: Run;
  unsubscribe: () => void;
  stale?: boolean;
  compactedTokens?: number;
  extraCompacting?: boolean;
  outputTiming?: { ttftMs: number; firstDeltaAt: number; lastDeltaAt: number };
  generationMetrics?: Pick<ContextUsageView, 'ttftMs' | 'tokensPerSecond'>;
}

export interface Run extends ReplyStream {
  id: string;
  readOnly?: boolean;
  history?: {
    notices: SessionNotice[];
    thinking: Map<string, ThinkingTime>;
    failures: { turnId: string; reason: string; at?: number }[];
  };
  usage?: { last: AgentMessage | undefined; value: ContextUsageView | null };
  goalAtRequest?: SessionGoal;
  goalLimited?: boolean;
  summaryFailed?: boolean;
  completedGoal?: string;
  receivedTask?: boolean;
  scheduled?: boolean;
  streamedReply?: boolean;
  lastAssistant?: AgentMessage;
  tool?: string;
  retry?: { attempt: number; maxAttempts: number };
  runaway?: string;
  cancelled?: boolean | 'goal' | 'user';
  finishing?: boolean;
  steers: { prompt: string; input: ChatAskInput; inputId: string }[];
  notices: TaskNotice[];
  captured?: Promise<void>;
  done: Promise<void>;
}

export const live = new Map<string, Live>();

export const liveSteps = new Map<string, Map<string, AgentToolResult>>();

export type ThinkingTime = { startedAt: number; finishedAt?: number };

export const liveThinking = new Map<string, Map<string, ThinkingTime>>();

type ChatMessage = WorkspaceChat['messages'][number];

export const liveProjection = new Map<
  string,
  { source: AgentMessage[]; input: AgentMessage[]; messages: ChatMessage[] }
>();

export const publishedRevisions = new Map<string, number>();

export const publishedMessages = new Map<string, ChatMessage[]>();

export const sessionRunning = (id: string) => Boolean(live.get(id)?.run);

export function sessionBranch(id: string): {
  branch: SessionEntry[];
  runningTurn?: string;
  turnRecords: ReadonlyMap<string, TurnRecord>;
} {
  const entry = live.get(id);
  if (entry)
    return {
      branch: entry.session.sessionManager.getBranch(),
      runningTurn: entry.run?.id,
      turnRecords: sessionTurnRecords(id),
    };
  const { file } = row(id);
  if (!file) return { branch: [], turnRecords: sessionTurnRecords(id) };
  verifySessionFile({ sessionId: id, file, source: 'open' });
  if (!existsSync(file)) return { branch: [], turnRecords: sessionTurnRecords(id) };
  return {
    branch: requirePiSync().SessionManager.open(file).getBranch(),
    turnRecords: sessionTurnRecords(id),
  };
}

export async function applySelection(id: string) {
  const entry = live.get(id);
  if (!entry) return;
  if (entry.run || entry.session.isCompacting) {
    entry.stale = true;
    return;
  }
  const choice = modelChoice(row(id));
  if (choice.kind !== 'ready') return;
  const { model, thinking } = await resolveModel(choice.selection);
  await entry.session.setModel(model);
  entry.session.setThinkingLevel(thinking);
  entry.providerId = choice.selection.provider.id;
}
