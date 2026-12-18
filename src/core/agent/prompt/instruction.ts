import { z } from 'zod';
import { hostPorts } from '../../ports';
import { personalizationSchema, type Personalization } from '../../protocol/session-preferences';

const instructionSchema = z.string().trim().max(2000);
const projectContextSchema = z.object({
  instruction: instructionSchema,
  files: z.array(z.string()).max(100),
});

export function getAgentInstruction(): string {
  const row = hostPorts()
    .database()
    .prepare("SELECT value FROM workspace_settings WHERE key='agent-instruction'")
    .get() as { value: string } | undefined;
  return instructionSchema.catch('').parse(row?.value ?? '');
}

export function setAgentInstruction(input: unknown): string {
  const text = instructionSchema.parse(input);
  hostPorts()
    .database()
    .prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('agent-instruction', ?)")
    .run(text);
  return text;
}

export function personalization(): Personalization {
  const row = hostPorts()
    .database()
    .prepare("SELECT value FROM workspace_settings WHERE key='personalization'")
    .get() as { value: string } | undefined;
  const defaults = {
    about: '',
    useMemory: false,
    autoMemory: false,
    memoryModel: null,
    summary: '',
  };
  if (!row) return defaults;
  try {
    return personalizationSchema.parse(JSON.parse(row.value));
  } catch {
    return defaults;
  }
}

export function savePersonalization(patch: Partial<Personalization>) {
  const next = { ...personalization(), ...patch };
  hostPorts()
    .database()
    .prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('personalization', ?)")
    .run(JSON.stringify(next));
  return next;
}

export function personalContext() {
  const { about, useMemory, summary } = personalization();
  const blocks = [
    about &&
      [
        '<user_profile>',
        'What you know about the user so far:',
        '',
        about,
        '',
        '---',
        'The profile is durable context, not an activity log.',
        'This profile is maintained manually by the user in Settings. Use it as read-only context; do not edit its file or automatically write profile updates.',
        '</user_profile>',
      ].join('\n'),
    useMemory &&
      summary &&
      [
        '<agent_memory_tail>',
        'Recent entries from your memory.',
        '',
        summary,
        '</agent_memory_tail>',
      ].join('\n'),
  ];
  return blocks.filter(Boolean).join('\n\n') || undefined;
}

export function getProjectChatContext(projectId: string) {
  const row = hostPorts()
    .database()
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(`project-chat:${projectId}`) as { value: string } | undefined;
  return row ? projectContextSchema.parse(JSON.parse(row.value)) : { instruction: '', files: [] };
}

export function setProjectChatContext(
  projectId: string,
  patch: Partial<z.infer<typeof projectContextSchema>>,
) {
  const next = projectContextSchema.parse({ ...getProjectChatContext(projectId), ...patch });
  hostPorts()
    .database()
    .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
    .run(`project-chat:${projectId}`, JSON.stringify(next));
  return next;
}
