import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import { runtimePreferences } from '../../session/preferences';
import {
  TodoJournal,
  todoCheckpointType,
  todoReminderType,
  validTodoEnvelope,
} from './todo-history';
import { TODO_STALE_USER_MESSAGES, todoUpdate } from './todo-reminder';
import type { ReminderBudget } from './admission';
import { unwrapSystemReminder } from './blocks';
import {
  batchType,
  envelope,
  packReminders,
  reminderPrefix as prefix,
  reminderParts,
  storedReminder,
  type ReminderMessage,
} from './batch';
import { reportProvider } from './diagnostics';
import { effectiveInterval, findReminderPolicy, reminderMode, type ReminderConfig } from './policy';
import { systemReminderService } from './service';
import {
  catalogSnapshot,
  sessionProviders,
  type ReminderSkill,
  type SessionProviderInput,
} from './session-providers';
import { reminderFingerprint, reminderSegmentStart } from './state';
import { backgroundTaskReminderUpdate } from './task-updates';
import type { ReminderFramework, SystemReminderTask } from './types';

const stamp = z.object({
  level: z.int().nonnegative(),
  revision: z.string(),
});

interface ReminderRequest {
  model: { id: string; provider: string };
  tools: ReadonlySet<string>;
  workspace: SessionProviderInput['workspace'];
  fullAccess: boolean;
  readOnly: boolean;
  ptc: boolean;
  catalog?: readonly ReminderSkill[];
  backgroundTasks?: readonly SystemReminderTask[];
}

function lastCatalog(branch: readonly SessionEntry[]) {
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = branch[index]!;
    if (entry.type === 'branch_summary' || entry.type === 'context_edit') return;
    if (entry.type !== 'custom_message') continue;
    const catalog = storedReminder(entry, prefix + 'skill-catalog');
    if (catalog)
      return {
        revision: stamp.safeParse(catalog.details).data?.revision,
        timestamp: catalog.timestamp,
      };
  }
}

function windowState(messages: readonly AgentMessage[]) {
  const previous = new Map<
    string,
    { content: string; revision: string; level: number; timestamp: number; turn: number }
  >();
  let turn = 0;
  let usedSkill = false;
  for (let index = reminderSegmentStart(messages); index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role === 'user') turn++;
    if (
      message.role === 'toolResult' &&
      message.toolName === 'read_skill' &&
      !message.isError &&
      message.details &&
      typeof message.details === 'object' &&
      'revision' in message.details
    )
      usedSkill = true;
    if (message.role !== 'custom' || message.display) continue;
    for (const part of reminderParts(message)) {
      if (!part.customType.startsWith(prefix) || typeof part.content !== 'string') continue;
      const parsed = stamp.safeParse(part.details);
      if (!parsed.success) continue;
      previous.set(part.customType, {
        ...parsed.data,
        content: part.content,
        timestamp: part.timestamp,
        turn,
      });
    }
  }
  return { turn, usedSkill, previous };
}

export class SessionReminders {
  private readonly journal = new TodoJournal('current');

  constructor(
    private readonly framework: ReminderFramework,
    private readonly config: ReminderConfig = runtimePreferences().reminders,
  ) {}

  afterCompaction(branch: readonly SessionEntry[]) {
    if (this.framework !== 'main') return;
    const data = this.journal.checkpoint(branch);
    if (data) return { type: todoCheckpointType, data };
  }

  pending(text: string | undefined): ReminderMessage | undefined {
    if (!text?.trim()) return;
    return {
      role: 'custom',
      customType: 'nisyro-hook-context',
      display: false,
      content: systemReminderService.build({ pending: [text] }),
      timestamp: Date.now(),
    };
  }

  prepare(request: ReminderRequest) {
    const { model, tools, workspace, fullAccess, ptc, readOnly } = request;
    const mode = reminderMode(this.config, model);
    const active =
      mode === 'critical'
        ? sessionProviders.resolveCritical(this.framework)
        : mode === 'off'
          ? []
          : sessionProviders.resolve(this.framework);
    const enabled = new Set(
      active
        .filter(({ name }) => findReminderPolicy(this.config, name)?.enabled !== false)
        .map(({ name }) => name),
    );
    const secrets =
      enabled.has('secret-env') && workspace !== 'remote' && fullAccess && tools.has('command')
        ? [...new Set(this.config.secretNames)]
            .filter((name) => Object.hasOwn(process.env, name))
            .sort()
        : [];
    const todoPolicy = this.config.providers?.['todo-state'];
    const todos =
      this.framework === 'main' &&
      mode !== 'off' &&
      tools.has('todo_write') &&
      !readOnly &&
      todoPolicy?.enabled !== false;
    if (todos) enabled.add('todo-state');
    const tasks =
      mode === 'all' &&
      request.backgroundTasks &&
      this.config.providers?.['background-tasks']?.enabled !== false;
    const project = (messages: AgentMessage[], branch?: readonly SessionEntry[]) => {
      const progress = todos && branch ? this.journal.project(branch) : undefined;
      const stale =
        progress && progress.users >= (todoPolicy?.staleUserMessages ?? TODO_STALE_USER_MESSAGES);
      const select = (message: ReminderMessage): ReminderMessage[] => {
        const type = message.customType;
        if (type === 'nisyro-background-tasks' && !tasks) return [];
        if (type === todoReminderType && (!todos || stale || !validTodoEnvelope(message)))
          return [];
        if (type.startsWith(prefix)) {
          const name = type.slice(prefix.length);
          if (
            this.framework === 'sidechat' &&
            mode === 'all' &&
            (name === 'ask-user-guidance' || name === 'media-output')
          )
            return [message];
          if (!enabled.has(name)) return [];
          if (
            name === 'secret-env' &&
            (!secrets.length ||
              stamp.safeParse(message.details).data?.revision !==
                reminderFingerprint(name, secrets))
          )
            return [];
          if (name === 'ask-user-guidance' && !tools.has('ask_user')) return [];
          if (name.startsWith('skill-') && !tools.has('read_skill')) return [];
        }
        if (mode === 'off' && typeof message.content === 'string') {
          if (type === 'nisyro-hook-context')
            return [{ ...message, content: unwrapSystemReminder(message.content) }];
          if (type === 'nisyro-context')
            return [
              {
                ...message,
                content: message.content
                  .replace('<system-reminder>\n', '')
                  .replace('\n</system-reminder>', ''),
              },
            ];
        }
        return [message];
      };
      return messages.flatMap((message): AgentMessage[] => {
        if (message.role !== 'custom' || message.display) return [message];
        if (message.customType !== batchType) return select(message);
        const parts = reminderParts(message);
        const kept = parts.flatMap(select);
        if (!kept.length || mode === 'off') return kept;
        return [kept.length === parts.length ? message : packReminders(kept)!];
      });
    };
    const updates = (
      messages: readonly AgentMessage[],
      branch: readonly SessionEntry[],
      now = Date.now(),
      budget?: () => ReminderBudget,
      pending?: ReminderMessage,
    ) => {
      const result = pending ? [pending] : [];
      if (todos) {
        const started = performance.now();
        const update = todoUpdate({
          progress: this.journal.project(branch),
          messages,
          now,
          policy: todoPolicy,
          budget,
          ptc,
        });
        if (update.skip) reportProvider('todo-state', started, update.skip);
        else {
          result.push(update.message);
          reportProvider(
            'todo-state',
            started,
            'rendered',
            Buffer.byteLength(update.message.content),
          );
        }
      }
      const { turn, usedSkill, previous } = windowState(messages);
      const catalog =
        enabled.has('skill-catalog') && request.catalog
          ? catalogSnapshot(request.catalog)
          : undefined;
      for (const provider of sessionProviders.resolve(this.framework)) {
        const started = performance.now();
        const { name } = provider;
        const skip = (reason: string) => reportProvider(name, started, reason);
        if (!enabled.has(name)) {
          skip(mode === 'all' ? 'disabled' : 'model');
          continue;
        }
        const policy = findReminderPolicy(this.config, name);
        const customType = prefix + name;
        const last = previous.get(customType);
        const block = provider.build({
          tools,
          workspace,
          catalog,
          usedSkill,
          secrets,
          ptc,
          readOnly,
          previous: !!last,
        });
        if (!block) {
          skip('empty');
          continue;
        }
        const content = envelope(block);
        const revision =
          name === 'skill-catalog' && catalog
            ? catalog.revision
            : reminderFingerprint(name, name === 'secret-env' ? secrets : content);
        const same = last && last.revision === revision && last.content === content;
        const cooldown = policy?.cooldownMs ?? provider.cooldownMs;
        if (cooldown !== undefined) {
          const cold = last ?? lastCatalog(branch);
          if (cold?.revision === revision && now - cold.timestamp < cooldown) {
            skip('cooldown');
            continue;
          }
        }
        if (same) {
          const interval = effectiveInterval(
            last.level,
            policy?.intervals,
            provider.intervals ?? [],
          );
          if (cooldown === undefined && (!interval || turn - last.turn < interval)) {
            skip(interval ? 'interval' : 'unchanged');
            continue;
          }
        }
        const details = { revision, level: same ? last.level + 1 : 0 };
        result.push({
          role: 'custom' as const,
          customType,
          display: false,
          content,
          details,
          timestamp: now,
        });
        reportProvider(name, started, 'rendered', Buffer.byteLength(content));
      }
      if (tasks && request.backgroundTasks) {
        const update = backgroundTaskReminderUpdate(
          messages,
          request.backgroundTasks,
          this.config.providers?.['background-tasks'],
        );
        if (update) result.push(update);
      }
      const batch = packReminders(result);
      return batch ? [batch] : [];
    };
    return { project, updates };
  }
}
