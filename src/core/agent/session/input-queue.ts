import { t as i18nT } from '../../protocol/i18n';
import { randomUUID } from 'node:crypto';
import type { ChatAskInput, ChatQueuedDraft } from '../../protocol/agent';
import { joinChatInputs } from '../../protocol/chat-input';
import { chatAttachmentView } from '../files/media';
import { addPendingInput, pendingInputIds, removePendingInput, takePendingInputs } from './inputs';
import { live, sessionBranch, type Live, type Run } from './live';
import { splitMeta, textOf, snapshot } from './projection';
import { preparePrompt } from './prompt';
import { row } from './store';

export async function steerRun(
  id: string,
  entry: Live,
  run: Run,
  input: ChatAskInput,
  inputId: string = randomUUID(),
) {
  addPendingInput(id, { id: inputId, input });
  try {
    const pending = preparePrompt(input, row(id), run.id, inputId);
    const { userText } = pending;
    const context = await entry.hooks?.submit(userText, 'steer', inputId);
    if (entry.run !== run || run.cancelled || run.finishing)
      throw new Error(i18nT('core.please_wait_for_the'));
    entry.hooks?.signal.throwIfAborted();
    const { prompt, images } = pending.publish(row(id));
    await entry.session.steer(prompt + (context ?? ''), images.length ? images : undefined);
    run.steers.push({ prompt, input, inputId });
  } catch (error) {
    removePendingInput(id, inputId);
    throw error;
  }
  return snapshot(id);
}

export function takeSteers(entry: Live, run: Run) {
  return entry.session.clearQueue().steering.flatMap((prompt) => {
    const { inputId } = splitMeta(prompt).meta;
    const index = run.steers.findIndex((steer) => steer.inputId === inputId);
    return index < 0 ? [] : run.steers.splice(index, 1);
  });
}

export function withdrawQueued(id: string): ChatQueuedDraft | null {
  const entry = live.get(id);
  if (!entry?.run) return null;
  const taken = takeSteers(entry, entry.run);
  for (const { inputId } of taken) removePendingInput(id, inputId);
  return queuedDraft(taken.map(({ input }) => input));
}

export function reconcilePendingInputs(id: string) {
  const pending = pendingInputIds(id);
  if (!pending.size) return;
  const { branch } = sessionBranch(id);
  for (let index = branch.length - 1; index >= 0 && pending.size; index--) {
    const entry = branch[index];
    if (entry?.type !== 'message' || entry.message.role !== 'user') continue;
    const { inputId } = splitMeta(textOf(entry.message.content)).meta;
    if (inputId && pending.delete(inputId)) removePendingInput(id, inputId);
  }
}

export function takeRestoredInput(id: string): ChatQueuedDraft | null {
  row(id);
  const entry = live.get(id);
  if (entry?.run || entry?.session.isCompacting) return null;
  reconcilePendingInputs(id);
  const pending = takePendingInputs(id);
  return queuedDraft(pending.map(({ input }) => input));
}

function queuedDraft(inputs: ChatAskInput[]): ChatQueuedDraft | null {
  if (!inputs.length) return null;
  const { text, tokens } = joinChatInputs(inputs);
  const view = (id: string) => {
    try {
      return [chatAttachmentView(id)];
    } catch (error) {
      console.error(i18nT('core.unable_to_recover_attachments'), error);
      return [];
    }
  };
  return {
    text,
    ...(tokens.length ? { tokens } : {}),
    comments: inputs.flatMap(({ comments }) => comments),
    attachments: inputs.flatMap(({ attachments }) => attachments.flatMap(view)),
  };
}
