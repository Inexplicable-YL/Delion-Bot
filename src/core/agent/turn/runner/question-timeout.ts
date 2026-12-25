interface PendingQuestion {
  turnId: string;
  content: string;
}
interface QuestionHost {
  eligible: () => boolean;
  busy: () => boolean;
  deliver: (question: PendingQuestion) => Promise<unknown>;
  failed: (error: unknown) => void;
}
interface Schedule {
  questionTimer?: NodeJS.Timeout;
}
export function cancelQuestion(owner: Schedule | undefined) {
  if (!owner) return;
  clearTimeout(owner.questionTimer);
  owner.questionTimer = undefined;
}
export function scheduleQuestion(owner: Schedule, question: PendingQuestion, host: QuestionHost) {
  cancelQuestion(owner);
  let timer: NodeJS.Timeout;
  const snapshot = { ...question };
  const expires = performance.now() + 120000;
  const run = () => {
    if (owner.questionTimer !== timer) return;
    try {
      if (!host.eligible() || performance.now() >= expires) {
        cancelQuestion(owner);
        return;
      }
      if (host.busy()) {
        timer = owner.questionTimer = setTimeout(run, 1000);
        return;
      }
      cancelQuestion(owner);
      void host.deliver(snapshot).catch(host.failed);
    } catch (error) {
      cancelQuestion(owner);
      host.failed(error);
    }
  };
  timer = owner.questionTimer = setTimeout(run, 60000);
}
