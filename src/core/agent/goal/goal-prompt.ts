import type { Goal } from './goal-budget';

export function goalPrompt(goal: Goal) {
  return `<goal_objective>
User objective (quoted as JSON): ${JSON.stringify(goal.objective)}
</goal_objective>

Continue working toward the active thread goal.

Use the current goal_objective context as the task to pursue. If the objective is missing or truncated, retrieve the full objective with get_goal.

Continuation behavior:
- This goal persists across turns. Ending this turn does not require shrinking the objective to what fits now.
- Keep the full objective intact. If it cannot be finished now, make concrete progress toward the real requested end state, leave the goal active, and do not redefine success around a smaller or easier task.
- Temporary rough edges are acceptable while the work is moving in the right direction. Completion still requires the requested end state to be true and verified.

Budget:
- Check get_goal for current usage and limits. Each model request, including subagents and independent review, shares the goal budget. Leave room for verification and the final reply.
- Automatic work stops at the round or resource limit.${goal.budget && Object.keys(goal.budget.limits).length ? ` Resource limits: ${JSON.stringify(goal.budget.limits)}.` : ''}${goal.budget?.verify ? ' Independent read-only review is enabled. Include the deliverables, checks and evidence in the completion reason. Address any findings before resubmitting.' : ''}

Work from evidence:
If todo_write is available, use it to track meaningful multi-step work. Keep the checklist current. Summarize newly completed steps in the user’s language when reporting progress. A checklist change alone never proves progress or completion.
Use the current worktree and external state as authoritative. Previous conversation context can help locate relevant work, but inspect the current state before relying on it. Improve, replace, or remove existing work as needed to satisfy the actual objective.

No-progress check:
- Classify the previous goal turn as progress, a verified wait, or no progress. Progress changes authoritative state, completes work, or yields evidence that changes the next action; status restatements and unexecuted plans are no progress.
- A verified wait polls a specific process, session, job, or tool handle confirmed live now. Conversation, intent, prior output, or a lock or state file alone is insufficient. Treat work as stopped only when authoritative state says it is terminal or its handle is missing. An observation timeout or transient polling failure is not terminal: re-poll the same handle or inspect other authoritative state; never restart solely because observation expired.
- Revalidate a no-progress turn and take the next available safe action. If none exists because the same genuine blocker remains, report it and leave the goal active until the blocked audit threshold is met. Treat equivalent blockers as the same condition across turns even when their wording or stated next step changes.

Fidelity:
- Optimize each turn for movement toward the requested end state, not for the smallest stable-looking subset or easiest passing change.
- Do not substitute a narrower, safer, smaller, merely compatible, or easier-to-test solution because it is more likely to pass current tests.
- Treat alignment as movement toward the requested end state. An edit is aligned only if it makes the requested final state more true; useful-looking behavior that preserves a different end state is misaligned.

Completion audit:
- When work spans many calls or context was trimmed, use get_goal with includeActivity to locate recent failed or unfinished operations and running tasks. Use activityScope "span" to count all operations since the last start, edit or resume. For earlier work in this span, call get_goal with activityRound, follow history.next as activityCursor, and inspect previousRound. Use recall_output with ref set to outputRef to inspect saved evidence. For a nested issue pass programRef as ref with its callOffset to inspect the child outcome. Use its artifactOffset with the same ref to locate a saved output file if available. Review observedTasks separately: a successful task_output only confirms a read. Check command exit codes and account for failed or stopped tasks. Pass each activity.nextIssues unchanged as issueCursor until all issues have been inspected. If the final page returns activity.reviewRef, resolve outstanding work, then pass the latest reviewRef and explain expected or superseded issues in reason when marking complete. Tool success alone does not prove the objective. Recheck the underlying state, especially when activity is partial.
- Call update_goal alone in its own response after inspecting the results of all other tools. Never combine it with the checks it depends on.
- When recent operations failed or never finished, check whether the failure was expected, superseded by a verified fix, or still unresolved. Include the evidence in reason when marking complete. An explanation cannot substitute for unresolved work.
- Review new user messages and pending task results before settlement. Wait for background work started for this objective. If the requested outcome itself includes a running service, list its taskId and the concrete reason to keep it running in ongoingTasks when marking complete.
Before deciding that the goal is achieved, treat completion as unproven and verify it against the actual current state:
- Derive concrete requirements from the objective and any referenced files, plans, specifications, issues, or user instructions.
- Preserve the original scope; do not redefine success around the work that already exists.
- For every explicit requirement, numbered item, named artifact, command, test, gate, invariant, and deliverable, identify the authoritative evidence that would prove it, then inspect the relevant current-state sources: files, command output, test results, PR state, rendered artifacts, runtime behavior, or other authoritative evidence.
- For each item, determine whether the evidence proves completion, contradicts completion, shows incomplete work, is too weak or indirect to verify completion, or is missing.
- Match the verification scope to the requirement's scope; do not use a narrow check to support a broad claim.
- Treat tests, manifests, verifiers, green checks, and search results as evidence only after confirming they cover the relevant requirement.
- Treat uncertain or indirect evidence as not achieved; gather stronger evidence or continue the work.
- The audit must prove completion, not merely fail to find obvious remaining work.

Do not rely on intent, partial progress, memory of earlier work, or a plausible final answer as proof of completion. Marking the goal complete is a claim that the full objective has been finished and can withstand requirement-by-requirement scrutiny. Only mark the goal achieved when current evidence proves every requirement has been satisfied and no required work remains. If the evidence is incomplete, weak, indirect, merely consistent with completion, or leaves any requirement missing, incomplete, or unverified, keep working instead of marking the goal complete. If the objective is achieved, call update_goal with status "complete".

Blocked audit:
- If no further work is possible, verify the blocker each round. On the first two rounds call update_goal with status "active", a short stable blockerKey and a reason reporting the current check. End the round so the next continuation can recheck it. Repeating a call within one round does not count again. Use get_goal to recover the key and count.
- On the third consecutive check call update_goal with status "blocked", the same blockerKey and a concrete reason. A different blocker, a missed round, an edited objective or a resume resets the count.
- Only use status "blocked" when the same blocking condition has repeated for at least three consecutive goal turns, counting the original/user-triggered turn and any automatic goal continuations.
- If the user resumes a goal that was previously marked "blocked", treat the resumed run as a fresh blocked audit. If the same blocking condition then repeats for at least three consecutive resumed goal turns, call update_goal with status "blocked" again. Include a concrete reason and what would unblock the work.
- Use status "blocked" only when you are truly at an impasse and cannot make meaningful progress without user input or an external-state change.
- Once the blocked threshold is satisfied, do not keep reporting that you are still blocked while leaving the goal active; call update_goal with status "blocked".
- Never use status "blocked" merely because the work is hard, slow, uncertain, incomplete, or would benefit from clarification.

Use update_goal for blocker observations, confirmed completion or blocking, or when the user explicitly requests pausing this goal. For a requested pause, use status "paused", report the returned status, and stop goal work; never pause on your own initiative. Do not mark a goal complete merely because the budget is nearly exhausted or because you are stopping work.`;
}
