import { t as i18nT } from '../../../core/protocol/i18n';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chatShareDirectory, insertSession } from '../../../core/agent/session/store';
import { deleteSession } from '../../../core/agent/session/commands';
import { userChatWrite } from '../../../core/agent/files/chat-files';
import { listGlobalSkills } from '../../../core/capabilities/skills';
import { emit } from '../../../core/ports';
import { workspaceContract } from '../../workspace/contract';
import type { OfficeDocumentFormat } from '../contract';
import docx from './templates/welcome-docx.base64?raw';
import pptx from './templates/welcome-pptx.base64?raw';
import xlsx from './templates/welcome-xlsx.base64?raw';

const templates: Record<OfficeDocumentFormat, { name: string; content: string }> = {
  docx: { name: 'document.new_document_docx', content: docx },
  pptx: { name: 'document.new_presentation_pptx', content: pptx },
  xlsx: { name: 'document.new_spreadsheet_xlsx', content: xlsx },
};

export async function createOfficeDocument({
  format,
}: {
  format: OfficeDocumentFormat;
}): Promise<{ sessionId: string; path: string }> {
  if (
    !listGlobalSkills().some(
      (skill) => skill.name === format && skill.origin === 'builtin' && skill.enabled,
    )
  )
    throw new Error(i18nT('document.please_first_install_the', { value0: format }));
  const template = templates[format];
  const name = i18nT(template.name);
  const sessionId = insertSession(null);
  try {
    const path = join(chatShareDirectory(sessionId), name);
    await userChatWrite(
      [path],
      () => writeFile(path, Buffer.from(template.content.trim(), 'base64'), { flag: 'wx' }),
      'workspace',
    );
    emit(workspaceContract, 'changed', [path]);
    return { sessionId, path };
  } catch (error) {
    await deleteSession(sessionId);
    throw error;
  }
}
