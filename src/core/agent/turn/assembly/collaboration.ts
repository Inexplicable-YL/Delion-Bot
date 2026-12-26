import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { ExecutionMode } from '../../sandbox/mode';
import {
  PLAN_PROMPT,
  PLAN_RESEARCH_PROMPT,
  DEFAULT_PROMPT,
} from '../../prompt/collaboration-prompt';
export const collaborationType = 'nisyro-collaboration-state';
function section(text: string) {
  return '<collaboration_mode>\n' + text + '\n</collaboration_mode>';
}
const planning = section(PLAN_PROMPT);
const researching = section(PLAN_RESEARCH_PROMPT);
const normal = section(DEFAULT_PROMPT);
function current(branch: readonly SessionEntry[]) {
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (!entry) continue;
    if (entry.type === 'custom' && entry.customType === collaborationType) {
      const value = entry.data;
      if (
        value &&
        typeof value === 'object' &&
        'prompt' in value &&
        (value.prompt === null || typeof value.prompt === 'string')
      )
        return value.prompt;
    }
    if (
      entry.type === 'message' &&
      entry.message.role === 'system' &&
      entry.message.sections?.collaboration_mode
    )
      return entry.message.sections.collaboration_mode;
  }
}
export function collaborationUpdate(
  branch: readonly SessionEntry[],
  mode: ExecutionMode,
  review: boolean,
) {
  const active = current(branch);
  let prompt = active;
  if (mode === 'plan') prompt = review ? planning : researching;
  else if (active === planning && review) prompt = normal;
  else if (active === researching || (!review && active)) prompt = null;
  return { prompt, changed: prompt !== undefined && prompt !== active };
}
