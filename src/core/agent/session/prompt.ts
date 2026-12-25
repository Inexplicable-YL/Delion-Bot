import { prepareAttachments } from '../turn/assembly/attachment-batch';
import { saveInputFile } from '../turn/assembly/upload-store';
import { randomUUID } from 'node:crypto';
import { chatMediaPath, readChatAttachment } from '../files/media';
import type { ExecutionMode } from '../sandbox/mode';
import { t as i18nT } from '../../protocol/i18n';
import type { ChatAskInput } from '../../protocol/agent';
import { chatInputText, parseChatBlocks, stripChatImageTokens } from '../../protocol/chat-input';
import { hostPorts } from '../../ports';
import { userChatWrite } from '../files/chat-files';

import { prepareReferences, type ReferenceScope } from '../turn/assembly/input/references';
import { inputSections } from '../turn/assembly/input/sections';
import { executionMode } from '../sandbox/mode';
import { scopedPromptPath, windowsDevice } from '../sandbox/scoped-files';
import { encodeMeta } from './projection';
import { chatSessionDirectory, type SessionRow } from './store';

export {
  sourcesBlock,
  uploadsBlock,
  COMMENTS_HEADER,
  CHANGE_REQUESTS_HEADER,
  DOCUMENT_ATTACHMENT,
  textAttachmentStart,
  TEXT_ATTACHMENT_END,
} from '../turn/assembly/input/framing';
function referenceScope(session: SessionRow, mode: ExecutionMode): ReferenceScope {
  return {
    mode,
    path: (source) => scopedPromptPath(session, source),
    title: (id) => {
      if (id === session.id) return;
      const row = hostPorts()
        .database()
        .prepare('SELECT title FROM sessions WHERE id=? AND project_id IS ? AND archived=0')
        .get(id, session.project_id) as { title: string } | undefined;
      return row?.title;
    },
  };
}
function policy(session: SessionRow, mode?: ExecutionMode) {
  return {
    mode: mode ?? executionMode(session),
    ordinary: session.project_id === null,
    remote: !!(session.project_id && hostPorts().projects.remoteOf(session.project_id)),
  };
}
export function preparePrompt(
  raw: ChatAskInput & { instructions?: string },
  session: SessionRow,
  turnId: string = randomUUID(),
  inputId?: string,
  override?: ExecutionMode,
) {
  const initial = policy(session, override);
  const input = structuredClone(raw);
  const publishReferences = prepareReferences(input, referenceScope(session, initial.mode));
  const blocks = parseChatBlocks(input.text);
  const userText = input.tokens?.length
    ? chatInputText(input.text)
    : stripChatImageTokens(input.text);
  const imageMeta = blocks.flatMap((block) =>
    block.type === 'image' ? [{ id: block.id, name: block.name }] : [],
  );
  const prepared = prepareAttachments(
    { image: chatMediaPath, attachment: readChatAttachment },
    input.attachments,
    imageMeta,
    initial,
  );
  const { images, attachments } = prepared;
  const sessionId = session.id;
  const projectId = session.project_id;
  const originalCwd = session.cwd;
  if (!userText.trim() && !images.length && !attachments.length && !input.comments.length)
    throw new Error(i18nT('core.please_enter_content_or'));

  function publish(current: SessionRow) {
    if (current.id !== sessionId || current.project_id !== projectId || current.cwd !== originalCwd)
      throw new Error(i18nT('core.invalid_file_reference'));
    if (current.archived) throw new Error(i18nT('core.please_restore_the_archived'));
    const state = policy(current, override);
    const scope = referenceScope(current, state.mode);
    const promptPath = scope.path;
    const references = publishReferences(scope);
    const { sources, sessions, comments } = references;
    if (!userText.trim() && !images.length && !attachments.length && !comments.length)
      throw new Error(i18nT('core.invalid_file_reference'));
    const sections = inputSections({
      references,
      files: attachments,
      ids: input.attachments,
      instructions: input.instructions,
      ordinary: state.ordinary,
    });
    const uploads = prepared.materialize(state, (name, bytes) => {
      const path = saveInputFile(
        {
          directory: chatSessionDirectory(sessionId),
          reserved: (stem) => windowsDevice.test(stem),
          write: (target, save) => userChatWrite([target], save),
        },
        name,
        bytes,
      );
      const scoped = promptPath(path);
      if (!scoped) throw new Error(i18nT('core.invalid_file_reference'));
      return scoped;
    });
    const { prefix, attachments: files } = sections(uploads);
    const meta = {
      turnId,
      body: userText,
      ...(inputId ? { inputId } : {}),
      ...(input.tokens?.length ? { tokens: input.tokens } : {}),
      ...(input.tokens?.length || files.length ? { bodyOffset: prefix.length } : {}),
      ...(sources.length ? { sources } : {}),
      ...(sessions.length ? { sessions } : {}),
      ...(imageMeta.length ? { images: imageMeta } : {}),
      ...(files.length ? { attachments: files } : {}),
      ...(comments.length ? { comments } : {}),
      ...(input.scheduled ? { scheduled: input.scheduled } : {}),
    };
    const prompt = encodeMeta(meta) + prefix + userText;

    return { prompt, userText, images, attachments, comments, turnId };
  }
  return { turnId, userText, publish };
}
export function composePrompt(
  input: ChatAskInput & { instructions?: string },
  session: SessionRow,
  turnId?: string,
  inputId?: string,
) {
  return preparePrompt(input, session, turnId, inputId).publish(session);
}
