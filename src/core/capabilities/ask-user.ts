import type { ToolDefinition } from '@earendil-works/pi-coding-agent';

const ASK_USER_POLICY_BODIES = {
  block:
    "User setting: every ask_user question in this context waits for the user's reply, and the async parameter is ignored. Each question pauses the task until the user responds, so ask only when you cannot proceed without the answer.",
  skip: 'User setting: ask_user never waits for a reply in this context, and the async parameter is ignored. Each call returns immediately; if the user answers, the answer arrives later as a new message.',
  auto: 'User setting: ask_user follows the async parameter again. Earlier ask-user-policy notes in this conversation no longer apply.',
  'goal-skip':
    "User setting: in Goal mode each ask_user question waits up to 60 seconds for the user's reply, and the async parameter is ignored. If the user does not answer in time, the recommended option of each question (or its first option) is selected automatically and returned to you, marked as not confirmed by the user.",
};

export type QuestionPolicy = keyof typeof ASK_USER_POLICY_BODIES;

export function questionPolicyPrompt(policy: QuestionPolicy, previous?: string | null) {
  if (policy === 'auto' && !previous) return;
  return ['<ask-user-policy>', ASK_USER_POLICY_BODIES[policy], '</ask-user-policy>'].join('\n');
}

export const ASK_USER_PROMPT = `<ask-user-guidance>
Resolve questions from the conversation and available files first. Use ask_user when missing facts or a choice of scope would change the deliverable. Handle routine execution details yourself.
Group related decisions in one questionnaire, one decision per question. Explain consequences and offer 2–4 concrete options. The user can type a custom answer. A recommended option never grants permission. Use the dedicated workflow for approvals.
</ask-user-guidance>`;

const questionParameters: Record<string, unknown> = {
  type: 'object',
  properties: {
    async: {
      type: 'boolean',
      description:
        "Set on every call. false: wait for the user's reply in the next message; use it when your next step depends on the answer. true: show the questions and return immediately, and any answer arrives later as a new message; use it when independent work remains. Omitted behaves like false. User settings may override this value; the tool result is authoritative.",
    },
    questions: {
      type: 'array',
      minItems: 1,
      maxItems: 4,
      items: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            minLength: 1,
            description: "A specific, directly answerable question in the user's language.",
          },
          multiple: {
            type: 'boolean',
            description:
              'Defaults to single. Use multiple only when the user may select a combination of options.',
          },
          options: {
            type: 'array',
            minItems: 2,
            maxItems: 4,
            description:
              'Provide 2-4 realistic choices. Put a reasonable, safe default first when one exists. Never add an Other option. Give a description for every option or for none.',
            items: {
              type: 'object',
              properties: {
                label: {
                  type: 'string',
                  minLength: 1,
                  description:
                    "Short, self-contained choice or action and its outcome, written in the user's language. This field is guaranteed to be visible; do not rely on the optional description for essential meaning. Do not write a recommendation marker such as (Recommended) or （推荐） in the label; use `recommended` instead.",
                },
                description: { type: 'string' },
                recommended: {
                  type: 'boolean',
                  description:
                    "Machine-readable recommendation highlighted in the question UI. Mark at most one option per question; outside Goal mode the runtime never selects it on the user's behalf. In Goal mode, if the user does not answer within 60 seconds, this option (or the first option if none is marked) may be selected automatically, so mark the safest reasonable choice; for a final-action confirmation, recommend leaving state unchanged.",
                },
              },
              required: ['label'],
            },
          },
        },
        required: ['question', 'options'],
      },
    },
  },
  required: ['questions'],
};

interface AskInput {
  async?: boolean;
  questions: {
    question: string;
    options: { label: string; description?: string; recommended?: boolean }[];
  }[];
}

export function askUserTool(policy: () => QuestionPolicy): ToolDefinition {
  return {
    name: 'ask_user',
    label: 'ask_user',
    description: [
      'Ask the local desktop user structured questions, either waiting for the answer or returning immediately (see `async`).',
      '',
      '**When to use**',
      '',
      '- Collect user decisions that determine the deliverable, such as its direction, one of several exclusive versions, facts only the user knows, or scope. Ask before building on a guess.',
      '- Never use ask_user for permission requests or plan approval. Use the dedicated approval workflow.',
      '- Resolve discoverable uncertainty first. Respect requests not to ask ordinary clarifying questions; required confirmations still apply.',
      '- Do not ask a choice that a dedicated user-action card already collects (for example, whether to install, enable, or connect a plugin).',
      '',
      '**Interaction**',
      '',
      '- Call the actual tool. Prose or simulated tool calls do not display a questionnaire or pause execution.',
      '- Gather related decisions in one concise questionnaire, even when conversational preferences favor one question at a time.',
      '- Set `async` on every call; omitting it waits like `false`.',
      '- `async: false` when your next step depends on the answer: the turn ends and the answer arrives in the next user message.',
      "- `async: true` when independent work remains: the call returns immediately. Continue only work that does not depend on the answer; when nothing independent is left, end the turn. Never assume an answer that decides the deliverable's direction; where you proceed on a likely answer for anything else, state it as an assumption. It arrives later as a new message; do not ask the same question again. Prefer this to guessing when you still have other work to do.",
      '- User settings may override `async`. Follow what the tool result reports.',
    ].join('\n'),
    parameters: questionParameters as ToolDefinition['parameters'],
    execute: async (_id, { questions, async: requested }: AskInput) => {
      const mode = policy();
      for (const { question, options } of questions) {
        if (!question.trim() || options.some(({ label }) => !label.trim()))
          throw new Error('Questions and option labels must not be blank.');
        if (new Set(options.map(({ description }) => !!description?.trim())).size > 1)
          throw new Error(
            `In "${question}", some options have a description and some do not. Give a description for every option or for none, then call ask_user again.`,
          );
        if (options.filter((option) => option.recommended).length > 1)
          throw new Error('Mark at most one recommended option per question.');
      }
      if (mode === 'skip' || (mode === 'auto' && requested)) {
        const text = [
          !requested &&
            "The user's settings make questions in this context never wait, so this call did not wait even though it asked to.",
          "The question is shown to the user; this call did not wait for an answer. Keep doing work that does not depend on the answer. Never assume an answer that decides the deliverable's direction; if your next step depends on one, end this turn instead. Where you proceed on a likely answer for anything else, state it as an assumption. If the user answers, the answer arrives as a new message; do not ask again.",
        ]
          .filter(Boolean)
          .join('\n');
        return { content: [{ type: 'text', text }], details: { async: true } };
      }
      const text = [
        requested &&
          "Note: the user's settings require questions in this context to wait for an answer, so this call waits even though async was requested.",
        'The questions are shown to the user. Wait for the reply.',
      ]
        .filter(Boolean)
        .join('\n');
      return {
        content: [{ type: 'text', text }],
        details:
          mode === 'goal-skip'
            ? {
                autoAnswer: [
                  "The user did not answer within 60 seconds, so the recommended option for each question was selected automatically. These are not the user's choices: when you mention them, say they were selected automatically and the user can still change them; never say the user chose or replied. Proceed on them. Never take an irreversible, externally visible, authentication, or other safety-sensitive action on an automatically selected answer; leave that step undone and continue other work. If the user wants something else, they will tell you in a new message.",
                  ...questions.map(({ question, options }) =>
                    JSON.stringify({
                      question,
                      answer: (options.find((option) => option.recommended) ?? options[0]!).label,
                    }),
                  ),
                ].join('\n'),
              }
            : undefined,
        terminate: true,
      };
    },
  };
}
