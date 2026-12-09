import type { ToolDefinition } from '@earendil-works/pi-coding-agent';

export const ASK_USER_PROMPT = `## Asking the user
Use ask_user only when you are blocked on a decision that is genuinely the user's to make: one you cannot resolve from the request, the files, or sensible defaults.
Reserve this for decisions where the user's answer changes what you do next — not for choices with a conventional default or facts you can verify in the files yourself. In those cases pick the obvious option, mention it in your response, and proceed.
The user may see only the question dialog: tool results and text you wrote earlier in this turn may not be on their screen while it is open. Make each question stand on its own: if it depends on something you found, say so briefly, and name the items you are asking about in the question itself.
Ask before the work that depends on the answer, so effort does not go into a direction the user would reject.
Ask when:
- The request has more than one reasonable reading and the readings lead to different results.
- Several approaches have real tradeoffs, such as scope, technology, design, structure, or output format, and the conversation does not show which one the user prefers.
- The result depends on a detail that the user has not given and that you cannot find out yourself.
- An action is hard to undo or affects things outside this conversation.
Do not ask about facts you can find by reading files, searching, or running read-only commands. Do not ask about minor choices that have an obvious default. Put related questions in one call. Do not ask the user to choose between options in plain text; use ask_user.`;

export const askUserTool: ToolDefinition = {
  name: 'ask_user',
  label: 'ask_user',
  description:
    'Ask the user one or more multiple-choice questions. The app shows the questions in place of the message input and ends your turn. The user answers in the next message. Call it alone as your last action. Use the reply language. Give each question 2 to 4 options. Options are mutually exclusive unless multiple is true. Each option has a concise label. A description is optional and appears under the label as one sentence on what the choice means or what follows from it. Within one question, give a description for every option or for none. If you recommend a specific option, make that the first option in the list and add "(Recommended)" at the end of the label. The app adds a free-text Other option, so omit it. A skipped question means you should use your judgment.',
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            multiple: { type: 'boolean' },
            options: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                properties: { label: { type: 'string' }, description: { type: 'string' } },
                required: ['label'],
              },
            },
          },
          required: ['question', 'options'],
        },
      },
    },
    required: ['questions'],
  } as unknown as ToolDefinition['parameters'],
  execute: async (
    _id,
    { questions }: { questions: { question: string; options: { description?: string }[] }[] },
  ) => {
    const mixed = questions.find(
      ({ options }) => new Set(options.map(({ description }) => !!description?.trim())).size > 1,
    );
    if (mixed)
      throw new Error(
        `In "${mixed.question}", some options have a description and some do not. Give a description for every option or for none, then call ask_user again.`,
      );
    return {
      content: [{ type: 'text', text: 'The questions are shown to the user. Wait for the reply.' }],
      details: undefined,
      terminate: true,
    };
  },
};
