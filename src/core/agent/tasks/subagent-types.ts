import { z } from 'zod';

export const subagentTypeSchema = z.enum(['worker', 'explore', 'verifier']);
export type SubagentType = z.infer<typeof subagentTypeSchema>;

interface SubagentProfile {
  use: string;
  hookName: string;
  tools?: ReadonlySet<string>;
  prompt?: string;
}

const inspectionTools = [
  'read',
  'ls',
  'find',
  'grep',
  'command',
  'read_skill',
  'recall_output',
  'web_search',
  'web_fetch',
];

const READ_ONLY_LIMITS =
  'Your tools only read. You cannot write files, delegate, or change external state, and command accepts only read-only git or gh queries in the foreground. If the task needs anything else, report that in your reply instead of looking for a workaround.';

export const subagentProfiles: Record<SubagentType, SubagentProfile> = {
  worker: {
    use: 'Default. Produces a change or runs commands, tests and builds within the scope you assign.',
    hookName: 'general-purpose',
  },
  explore: {
    use: 'Read-only research. Answers a question about files, history, past sessions or the web and returns the evidence.',
    hookName: 'Explore',
    tools: new Set([...inspectionTools, 'session_search', 'session_read']),
    prompt: `## Read-only research
You were delegated a question to investigate. ${READ_ONLY_LIMITS}
- Search broadly first, then read the passages that decide the answer. Issue independent searches together.
- Put the conclusion first, followed by the evidence with absolute file paths and line numbers or source URLs. Separate what you confirmed from what you inferred, and name what you did not check.`,
  },
  verifier: {
    use: 'Read-only check of finished work by someone who did not produce it. Returns a verdict and findings.',
    hookName: 'verifier',
    tools: new Set(inspectionTools),
    prompt: `## Read-only verification
You were asked to check work that someone else produced. ${READ_ONLY_LIMITS}
- Judge the actual files and diffs against the stated requirements. Treat claims in the request, such as passing tests, as unverified until you see the evidence.
- Look for what would make the work wrong: missed requirements, affected callers, edge cases and contradictions.
- Start with a verdict of pass, fail or inconclusive. For each finding give its severity, location and consequence. Name the checks you could not run, such as tests or builds.`,
  },
};

export const readOnlySubagent = (type: SubagentType) => subagentProfiles[type].tools !== undefined;

export const defaultSubagentType = (readOnly: unknown): SubagentType =>
  readOnly === true ? 'explore' : 'worker';

export function hookSubagentName(
  { agent, readOnly }: Record<string, unknown>,
  storedType?: SubagentType,
) {
  const type = subagentTypeSchema.catch(defaultSubagentType(readOnly)).parse(agent ?? storedType);
  return subagentProfiles[type].hookName;
}

export const subagentTypeList = subagentTypeSchema.options
  .map((type) => `- ${type}: ${subagentProfiles[type].use}`)
  .join('\n');
