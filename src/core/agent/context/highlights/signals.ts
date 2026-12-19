export type Voice = 'user' | 'reply';
export type Topic =
  | 'correction'
  | 'constraint'
  | 'deliverable'
  | 'decision'
  | 'pending'
  | 'verification'
  | 'reference';

interface Signal {
  topic: Topic;
  test: RegExp;
}

const requests: Signal[] = [
  {
    topic: 'correction',
    test: /\b(?:actually|correction|change of plan|instead of|i meant|stop doing|replace that|disregard my|on second thought|cancel the|new requirement)\b|更正|纠正|改为|改成|改一下|我指的是|我的意思是|取消之前|调整为|补充要求|先停|先别|不要再|刚才说错/i,
  },
  {
    topic: 'constraint',
    test: /\b(?:do not|don't|never|avoid|must(?:n't)?|only|keep|forbid(?:den)?|without|at most|at least|no more than|no less than|shall not|exactly|unless|preserve|require[ds]?|limited to)\b|不要|不得|必须|不能|禁止|仅限|只允许|只需要|只改|保留|维持|确保|至少|不超过|不允许|最多|无需|不需要|前提下|务必/i,
  },
  {
    topic: 'deliverable',
    test: /\b(?:deliverables?|acceptance criteria|expected output|please|return|provide|submit|publish|deliver|implement|commit|make sure|output format)\b|交付|验收|请将|请把|请用|需要完成|输出|提交|实现|最终|目标|格式要求/i,
  },
];

const replies: Signal[] = [
  {
    topic: 'pending',
    test: /\b(?:blocked|blocking|waiting for|not yet|could not|couldn't|unable to|unresolved|unverified|pending|remaining|next steps?|follow up|still need|before continuing|yet to)\b|尚未|未完成|未验证|无法|待确认|待处理|待验证|阻塞|剩余|下一步|还需要|仍需|还没有|暂未/i,
  },
  {
    topic: 'decision',
    test: /\b(?:decided|chosen|selected|agreed|adopted|assumptions?|tradeoffs?|because|recommended|conclusion|decisions?)\b|决定|采用|选择了|原因是|假设|结论|约定|取舍|确定使用|建议/i,
  },
  {
    topic: 'verification',
    test: /\b(?:verified|validated|checks? (?:passed|failed)|tests? (?:passed|failed)|[0-9]+ (?:passed|failed|skipped)|regression|typecheck|build failed|linted)\b|测试通过|已通过|检查失败|构建失败|验证了|已验证|回归测试|测试失败/i,
  },
];

const reference =
  /(?:^|\s)(?:[a-z]:[\\/]|\.{0,2}\/)[^\s]+|(?:\b[\w.-]+\/)+[\w.-]+\.[a-z0-9]{1,8}\b|\b(?:issue|pr|commit)\s+#?[0-9a-f]{3,}\b/i;

const scores: Record<Topic, number> = {
  correction: 12,
  constraint: 10,
  deliverable: 7,
  decision: 9,
  pending: 11,
  verification: 8,
  reference: 4,
};

export function sentenceSignal(body: string, voice: Voice) {
  const signals = voice === 'user' ? requests : replies;
  const signal = signals.find((item) => item.test.test(body));
  const path = reference.test(body);
  const topic = signal?.topic ?? (path ? 'reference' : undefined);
  if (!topic) return;
  const score =
    scores[topic] + (signal && path ? 2 : 0) + (/^\s*(?:[-*] |\d+[.)] |\[ \] )/.test(body) ? 1 : 0);
  return { topic, score };
}
