import { hostPorts } from '../../ports';
import { GOAL_ROUND } from '../goal/goal';
import { isSteeringBoundary } from '../stream/stream-steering';
import { TASK_NOTICE } from '../tools/execution-facts';
import { sessionBranch } from './live';
import { splitMeta, textOf } from './projection';
import {
  localCommandReplies,
  modelChoice,
  preloadPi,
  readPermissionMode,
  row,
  type ModelChoice,
} from './store';
import type { TurnRecord } from './turns';

const maxFeedbackTurns = 8;
const maxRawTurnJsonBytes = 56 * 1024 * 1024;

export interface FeedbackSessionMeta {
  id: string;
  title: string;
  project_id: string;
  project_name: string;
  kind: 'normal' | 'project';
  is_remote: boolean;
  cwd: string;
  provider: string;
  model: string;
  effort: string;
  permission_mode: string;
  total_turns: number;
  included_turns: number;
}

export interface FeedbackTurnSnapshot {
  turnId: string;
  model?: string;
  provider?: string;
  stopReason?: string;
  usage?: unknown;
  record?: TurnRecord;
  entries: unknown[];
}

export interface FeedbackSessionSnapshot {
  session: FeedbackSessionMeta;
  turns: FeedbackTurnSnapshot[];
}

function modelFields(choice: ModelChoice): { provider: string; model: string; effort: string } {
  if (choice.kind === 'ready') {
    return {
      provider: choice.selection.provider.id,
      model: choice.selection.model,
      effort: choice.selection.effort ?? '',
    };
  }
  if (choice.kind === 'unavailable') {
    return {
      provider: choice.providerId,
      model: choice.model,
      effort: '',
    };
  }
  return { provider: '', model: '', effort: '' };
}

function stripLargeImages(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripLargeImages);
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if (record.type === 'image' && typeof record.data === 'string' && record.data.length > 4096) {
    return {
      type: 'image',
      mimeType: typeof record.mimeType === 'string' ? record.mimeType : 'application/octet-stream',
      omittedForSize: true,
      byteLength: Buffer.byteLength(record.data, 'base64'),
    };
  }
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(record)) {
    out[key] = stripLargeImages(child);
  }
  return out;
}

function turnStarterId(entry: unknown): string | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const rec = entry as Record<string, unknown>;
  if (rec.type === 'message') {
    const msg = rec.message as Record<string, unknown> | undefined;
    if (!msg || msg.role !== 'user') return undefined;
    if (isSteeringBoundary(msg as Parameters<typeof isSteeringBoundary>[0])) return undefined;
    const raw = textOf(msg.content as Parameters<typeof textOf>[0]);
    const parsed = splitMeta(raw);
    return parsed.meta.turnId || (typeof rec.id === 'string' ? rec.id : 'user-turn');
  }
  if (
    rec.type === 'custom_message' &&
    (rec.customType === GOAL_ROUND || rec.customType === TASK_NOTICE)
  ) {
    const details = rec.details as { turnId?: string } | undefined;
    return details?.turnId || (typeof rec.id === 'string' ? rec.id : String(rec.customType));
  }
  return undefined;
}

export function groupBranchTurns(
  branch: readonly unknown[],
  turnRecords: ReadonlyMap<string, TurnRecord>,
  limit = maxFeedbackTurns,
): { totalTurns: number; turns: FeedbackTurnSnapshot[] } {
  const groups: FeedbackTurnSnapshot[] = [];
  let current: FeedbackTurnSnapshot | null = null;
  for (const rawEntry of branch) {
    const starter = turnStarterId(rawEntry);
    if (starter !== undefined) {
      current = {
        turnId: starter,
        record: turnRecords.get(starter),
        entries: [],
      };
      groups.push(current);
    }
    if (!current) {
      current = {
        turnId: 'prelude',
        entries: [],
      };
      groups.push(current);
    }
    current.entries.push(rawEntry);
    const rec = rawEntry as Record<string, unknown> | null;
    if (rec?.type === 'message') {
      const msg = rec.message as Record<string, unknown> | undefined;
      if (msg?.role === 'assistant') {
        if (typeof msg.model === 'string') current.model = msg.model;
        if (typeof msg.provider === 'string') current.provider = msg.provider;
        if (typeof msg.stopReason === 'string') current.stopReason = msg.stopReason;
        if (msg.usage !== undefined) current.usage = msg.usage;
      }
    }
  }
  const sliced = groups.slice(-limit);
  const serializedSize = Buffer.byteLength(JSON.stringify(sliced), 'utf8');
  const turns =
    serializedSize > maxRawTurnJsonBytes
      ? (stripLargeImages(sliced) as FeedbackTurnSnapshot[])
      : sliced;
  return { totalTurns: groups.length, turns };
}

export async function captureFeedbackSnapshot(sessionId: string): Promise<FeedbackSessionSnapshot> {
  await preloadPi();
  const meta = row(sessionId);
  const project = meta.project_id ? hostPorts().projects.find(meta.project_id) : null;
  const isRemote = meta.project_id
    ? Boolean(hostPorts().projects.remoteOf(meta.project_id))
    : false;
  const modelInfo = modelFields(modelChoice(meta));
  const { branch, turnRecords } = sessionBranch(sessionId);
  const grouped = groupBranchTurns(branch, turnRecords, maxFeedbackTurns);
  const commands = localCommandReplies(sessionId);
  if (commands.length && grouped.turns.length) {
    const lastTurn = grouped.turns[grouped.turns.length - 1]!;
    lastTurn.entries.push({ type: 'local_command_replies', replies: commands.slice(-20) });
  }
  return {
    session: {
      id: meta.id,
      title: meta.title,
      project_id: meta.project_id ?? '',
      project_name: project?.name ?? '',
      kind: meta.project_id ? 'project' : 'normal',
      is_remote: isRemote,
      cwd: meta.cwd ?? project?.path ?? '',
      provider: modelInfo.provider,
      model: modelInfo.model,
      effort: modelInfo.effort,
      permission_mode: readPermissionMode(sessionId),
      total_turns: grouped.totalTurns,
      included_turns: grouped.turns.length,
    },
    turns: grouped.turns,
  };
}
