import { channel } from 'node:diagnostics_channel';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { textTokens } from '../text-cost';
import {
  reminderFingerprint,
  reminderWindowState,
  type ReminderEntryInfo,
  type ReminderWindowState,
} from './state';
import type { SystemReminderPriority } from './types';

export type ReminderAdmissionReason =
  'admitted' | 'updated' | 'unchanged' | 'duplicate' | 'empty' | 'over-budget' | 'forced';

export interface ReminderBudget {
  currentTokens: number;
  limitTokens: number;
  maxBytes?: number;
  estimateTokens?: (content: string) => number;
}

export interface ReminderCandidate {
  customType: string;
  content: string;
  priority?: SystemReminderPriority;
}

export interface ReminderAdmission {
  admit: boolean;
  reason: ReminderAdmissionReason;
  fingerprint: string;
  bytes: number;
  tokens: number;
  existing?: ReminderEntryInfo;
  state: ReminderWindowState;
  overBudget?: boolean;
  remainingTokens?: number;
}

export interface ReminderAdmissionInput {
  messages: readonly AgentMessage[];
  candidate: ReminderCandidate;
  budget?: ReminderBudget;
  force?: boolean;
  supersede?: boolean;
  modelId?: string;
}

const diagnostics = channel('nisyro.agent.system-reminder.admission');

function publish(decision: ReminderAdmission) {
  if (!diagnostics.hasSubscribers) return;
  try {
    diagnostics.publish({
      customType: decision.state.customType,
      admit: decision.admit,
      reason: decision.reason,
      tokens: decision.tokens,
      bytes: decision.bytes,
      ...(decision.remainingTokens !== undefined && {
        remainingTokens: decision.remainingTokens,
      }),
    });
  } catch {
    console.error('Could not publish reminder admission diagnostics');
  }
}

export function estimateReminderTokens(content: string, modelId?: string) {
  return Math.max(0, textTokens(content, modelId));
}

export function admitSystemReminder(input: ReminderAdmissionInput): ReminderAdmission {
  const { messages, candidate, budget, force, supersede, modelId } = input;
  const state = reminderWindowState(messages, candidate.customType);
  const fingerprint = reminderFingerprint(candidate.customType, candidate.content);
  const bytes = Buffer.byteLength(candidate.content);
  const tokens = budget?.estimateTokens
    ? budget.estimateTokens(candidate.content)
    : estimateReminderTokens(candidate.content, modelId);
  const base = {
    fingerprint,
    bytes,
    tokens,
    state,
    ...(state.latest && { existing: state.latest }),
  };
  let decision: ReminderAdmission;
  if (force) decision = { ...base, admit: true, reason: 'forced' };
  else if (!candidate.content.trim()) decision = { ...base, admit: false, reason: 'empty' };
  else if (!supersede && state.fingerprints.includes(fingerprint))
    decision = {
      ...base,
      admit: false,
      reason: state.activeFingerprint === fingerprint ? 'unchanged' : 'duplicate',
    };
  else {
    const remainingTokens =
      budget !== undefined ? budget.limitTokens - budget.currentTokens : undefined;
    const overTokens = remainingTokens !== undefined && tokens > remainingTokens;
    const overBytes = budget?.maxBytes !== undefined && bytes > budget.maxBytes;
    const overBudget = overTokens || overBytes;
    if (overBudget && candidate.priority !== 'critical')
      decision = {
        ...base,
        admit: false,
        reason: 'over-budget',
        overBudget: true,
        ...(remainingTokens !== undefined && { remainingTokens }),
      };
    else
      decision = {
        ...base,
        admit: true,
        reason: state.present ? 'updated' : 'admitted',
        ...(overBudget && { overBudget: true }),
        ...(remainingTokens !== undefined && { remainingTokens }),
      };
  }
  publish(decision);
  return decision;
}

export function candidateFromMessage(message: Extract<AgentMessage, { role: 'custom' }>) {
  const content =
    typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '');
  return {
    customType: message.customType,
    content,
  };
}
