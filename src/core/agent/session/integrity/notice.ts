import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import { t as i18nT } from '../../../protocol/i18n';
import { sessionIssues, type IssueCounts, type SessionIssue } from './inspect';

export const REPAIR_NOTICE = 'nisyro-session-repair';

const repairNotice = z.object({
  id: z.string(),
  at: z.number(),
  issues: z.partialRecord(z.enum(sessionIssues), z.number()),
});

export interface RepairNotice {
  id: string;
  at: number;
  label: string;
  text: string;
}

const issueText: Record<Exclude<SessionIssue, 'truncated-tail'>, (count: number) => string> = {
  'missing-header': () => i18nT('core.session_issue_missing_header'),
  'malformed-line': (value0) => i18nT('core.session_issue_malformed_line', { value0 }),
  'invalid-entry': (value0) => i18nT('core.session_issue_invalid_entry', { value0 }),
  'duplicate-id': (value0) => i18nT('core.session_issue_duplicate_id', { value0 }),
  'missing-parent': (value0) => i18nT('core.session_issue_missing_parent', { value0 }),
  'parent-cycle': (value0) => i18nT('core.session_issue_parent_cycle', { value0 }),
  'orphan-tool-result': (value0) => i18nT('core.session_issue_orphan_tool_result', { value0 }),
  'history-changed': () => i18nT('core.session_issue_history_changed'),
  'history-shortened': () => i18nT('core.session_issue_history_shortened'),
  'dangling-tool-call': (value0) => i18nT('core.session_issue_dangling_tool_call', { value0 }),
};

export function describeIssues(issues: IssueCounts): string[] {
  return sessionIssues.flatMap((kind) => {
    if (kind === 'truncated-tail') return [];
    const count = issues[kind] ?? 0;
    return count > 0 ? [issueText[kind](count)] : [];
  });
}

export function repairEntry(leaf: string | null, id: string, issues: IssueCounts, at: number) {
  return {
    type: 'custom',
    customType: REPAIR_NOTICE,
    data: { id, at, issues },
    id,
    parentId: leaf,
    timestamp: new Date(at).toISOString(),
  };
}

export function readRepairNotices(branch: readonly SessionEntry[]): RepairNotice[] {
  return branch.flatMap((entry) => {
    if (entry.type !== 'custom' || entry.customType !== REPAIR_NOTICE) return [];
    const parsed = repairNotice.safeParse(entry.data);
    if (!parsed.success) return [];
    const { id, at, issues } = parsed.data;
    const list = describeIssues(issues)
      .map((issue) => `- ${issue}`)
      .join('\n');
    if (!list) return [];
    return [
      {
        id,
        at,
        label: i18nT('core.session_repair_label'),
        text: `${i18nT('core.session_repair_summary')}\n\n${list}`,
      },
    ];
  });
}
