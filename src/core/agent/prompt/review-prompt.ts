import { runVcsReads, vcsReadCommand } from '../sandbox/read-vcs';
import { scopedDirectories, type ScopedDirectory } from '../sandbox/mode';
import type { SessionPreferences } from '../../protocol/session-preferences';
import type { SessionRow } from '../session/store';

const REVIEW_GUIDELINES = `Review guidelines:
- Stay read-only: inspect with git and file reads, and do not edit files, commit, or push.
- Flag only issues introduced by these changes that the author would fix if they knew about them: discrete, actionable problems that affect correctness, security, performance, or maintainability. Skip pre-existing issues, trivial style, and clearly intentional changes.
- Do not speculate: identify the code that is provably affected, and re-check each finding against the current code before reporting it.
- Start each finding with a priority tag ([P0] blocking, [P1] urgent, [P2] normal, [P3] nice to have) and a short title, cite the file and the shortest line range, and explain in one paragraph why it is a problem and when it happens.
- List every qualifying finding. If there are none, say so plainly.
- End with an overall verdict on whether the change is correct: existing code and tests will not break and nothing blocks it.`;

async function git(root: ScopedDirectory, ...args: string[]) {
  const read = vcsReadCommand(['git', ...args], 'bash', root);
  const result = read && (await runVcsReads([read], root, AbortSignal.timeout(20_000)));
  return result?.exitCode === 0 ? result.output.trim() : null;
}

async function defaultBranch(root: ScopedDirectory) {
  const upstream = await git(root, 'rev-parse', '--abbrev-ref', '@{upstream}');
  const remoteHeads = new Map(
    (
      (await git(
        root,
        'for-each-ref',
        '--format=%(refname:lstrip=2) %(symref:lstrip=2)',
        'refs/remotes',
      )) ?? ''
    )
      .split('\n')
      .map((line) => line.split(' '))
      .filter(([ref, target]) => ref?.endsWith('/HEAD') && target)
      .map(([ref, target]) => [ref!.slice(0, -'/HEAD'.length), target!]),
  );
  for (const remote of [upstream?.split('/')[0], 'origin', ...remoteHeads.keys()]) {
    const target = remote && remoteHeads.get(remote);
    if (target) return target;
  }
  for (const ref of ['heads/main', 'heads/master', 'remotes/origin/main', 'remotes/origin/master'])
    if ((await git(root, 'show-ref', '--verify', '--quiet', `refs/${ref}`)) !== null)
      return ref.slice(ref.indexOf('/') + 1);
  return null;
}

async function reviewRequest(meta: SessionRow, args: string) {
  const root = meta.project_id ? scopedDirectories(meta)[0] : undefined;
  if (!root || (await git(root, 'rev-parse', '--show-toplevel')) === null)
    throw new Error('代码审查需要在 Git 仓库的项目会话中使用');
  const refs = args.split(/\s+/).filter(Boolean);
  if (refs.length > 2) throw new Error('用法：/代码审查 [分支] [参照分支]');
  if (!refs.length && (await git(root, 'status', '--porcelain')))
    return `Review the current code changes (staged, unstaged, and untracked files) and provide prioritized findings. Use \`git status\` and \`git diff HEAD\` to inspect them, and read untracked files directly.\n\n${REVIEW_GUIDELINES}`;
  const head = refs[0] ?? (await git(root, 'rev-parse', '--abbrev-ref', 'HEAD')) ?? 'HEAD';
  const base = refs[1] ?? (await defaultBranch(root));
  if (!base) throw new Error('找不到主分支，请用 /代码审查 <分支> <参照分支> 指定参照分支');
  const [headCommit, baseCommit, current] = await Promise.all(
    [head, base, 'HEAD'].map((ref) => git(root, 'rev-parse', '--verify', `${ref}^{commit}`)),
  );
  for (const [ref, commit] of [
    [head, headCommit],
    [base, baseCommit],
  ])
    if (!commit) throw new Error(`找不到分支「${ref}」`);
  const commits = Number(await git(root, 'rev-list', '--count', `${base}..${head}`));
  if (!commits)
    throw new Error(
      refs.length
        ? `「${head}」相对「${base}」没有新的提交`
        : `没有未提交的改动，当前分支相对「${base}」也没有新的提交`,
    );
  return [
    `Review the code changes in \`${head}\` against the base branch \`${base}\` (${commits} ${commits === 1 ? 'commit' : 'commits'}) and provide prioritized findings. Use \`git log ${base}..${head}\` and \`git diff ${base}...${head}\` to inspect them.`,
    ...(headCommit === current
      ? []
      : [
          `\`${head}\` is not checked out, so read its files with \`git show ${head}:<path>\` rather than from the working tree.`,
        ]),
    REVIEW_GUIDELINES,
  ].join('\n\n');
}

export async function reviewPrompt(
  meta: SessionRow,
  args: string,
  { reviewMode, reviewRules }: Pick<SessionPreferences, 'reviewMode' | 'reviewRules'>,
) {
  const review = [
    await reviewRequest(meta, args),
    ...(reviewRules
      ? [
          `Apply these user review rules when they do not conflict with the review guidelines above:\n<user-review-rules>\n${reviewRules.replaceAll('</user-review-rules>', '&lt;/user-review-rules&gt;')}\n</user-review-rules>`,
        ]
      : []),
  ].join('\n\n');
  return reviewMode === 'subagent'
    ? `Delegate this code review to one subagent with the task tool, using the review request below unchanged as its prompt. When it replies, relay its findings and verdict to the user without reviewing the changes again. If the task tool is unavailable or the subagent fails, do the review yourself.\n\nReview request:\n\n${review}`
    : review;
}
