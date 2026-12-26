import { SteeringSequence } from './sequence';
import type { Run } from '../../../session/live';
import type { ChatAskInput } from '../../../../protocol/agent';
interface State {
  queue: SteeringSequence;
  pending: Map<string, ChatAskInput>;
  withdrawn: Set<string>;
  accepted: Set<string>;
}
const queues = new WeakMap<Run, State>();
function forRun(run: Run, sessionId: string) {
  const current = queues.get(run);
  if (current) return current;
  const state: State = {
    queue: new SteeringSequence(sessionId, run.id),
    pending: new Map(),
    withdrawn: new Set(),
    accepted: new Set(run.steers.map((item) => item.inputId)),
  };
  queues.set(run, state);
  return state;
}
export function steeringPending(run: Run) {
  return Boolean(queues.get(run)?.queue.pending);
}
export async function finishSteering(run: Run) {
  await queues.get(run)?.queue.seal();
}
export function withdrawSteering(run: Run) {
  const state = queues.get(run);
  const inputs: { inputId: string; input: ChatAskInput }[] = [];
  if (!state) return inputs;
  for (const inputId of state.queue.withdraw()) {
    const input = state.pending.get(inputId);
    if (!input) continue;
    state.withdrawn.add(inputId);
    inputs.push({ inputId, input });
  }
  return inputs;
}
interface Options<T> {
  sessionId: string;
  run: Run;
  inputId: string;
  input: ChatAskInput;
  current: () => boolean;
  inactive: () => Error;
  admit: () => void;
  reject: () => void;
  review: (signal: AbortSignal) => Promise<T>;
  publish: (value: T) => Promise<void>;
}
export async function submitSteering<T>(options: Options<T>) {
  const { sessionId, run, inputId, input } = options;
  const state = forRun(run, sessionId);
  if (
    !options.current() ||
    state.pending.has(inputId) ||
    state.accepted.has(inputId) ||
    state.queue.has(inputId)
  )
    throw options.inactive();
  options.admit();
  state.pending.set(inputId, input);
  try {
    await state.queue.enqueue(inputId, {
      current: options.current,
      inactive: options.inactive,
      prepare: options.review,
      submit: async (value) => {
        await options.publish(value);
        state.accepted.add(inputId);
      },
      reject: () => {
        if (!state.withdrawn.has(inputId)) options.reject();
      },
    });
  } catch (error) {
    if (!state.withdrawn.has(inputId)) throw error;
  } finally {
    state.pending.delete(inputId);
    state.withdrawn.delete(inputId);
  }
}
