import { defineModule } from '../../app/module';
import { registerBuiltinSkill, registerCommandDomain } from '../../core/capabilities/commands';
import { DOCUMENT_SKILLS, documentSkillsDependency } from './main/document-skills';
export {
  DOCUMENT_SKILLS,
  documentSkillsDependency,
  installDocumentSkills,
  cancelDocumentSkillsInstallation,
} from './main/document-skills';
import { registerDocumentReader } from '../../core/capabilities/documents';
import { emit } from '../../core/ports';
import { implement } from '../../core/protocol/contract';
import {
  readWorkspaceEntry,
  readHtmlAsset,
  saveNoteImage,
  saveWorkspaceNote,
  openResourceFile,
} from '../workspace';
import { prepareDocumentFile } from './main/resource-job';
import { documentContract } from './contract';
import { exportDocument } from './main/export';
import { exportOfficePdf } from './main/office-export';
import { documentDomain } from './main/reader-agent';
import { createOfficeDocument } from './main/create-office';
import { stageChatMedia } from '../../core/agent/media';
import { DOCUMENT_SKILL, documentDependency, verifyDocumentRuntime } from './main/reader-runtime';

export { exportOfficePdf } from './main/office-export';
export { prepareDocumentFile, releaseDocumentResource } from './main/resource-job';
export { classifyOfficeFile } from './main/office-parse';
export {
  DOCUMENT_SKILL,
  assertDocumentDependency,
  cancelDocumentInstallation,
  documentDependency,
  documentPython,
  documentRuntimeDirectory,
  installDocumentDependency,
} from './main/reader-runtime';

export const documentModule = defineModule({
  id: 'document',
  ipc: implement(documentContract, {
    stageRegionImage: (bytes) => stageChatMedia('文档选区.png', Buffer.from(bytes)),
    createOffice: createOfficeDocument,
    skillsDependency: documentSkillsDependency,
    read: readWorkspaceEntry,
    readHtmlAsset: ({ documentId, path }) => readHtmlAsset(documentId, path),
    saveNote: ({ id, text, revision, undoRedo }) => saveWorkspaceNote(id, text, revision, undoRedo),
    saveNoteImage: ({ id, name, bytes }) => saveNoteImage(id, name, bytes),
    openResourceFile,
    exportDocument,
    exportOfficePdf: (ref) =>
      exportOfficePdf(ref, (progress) =>
        emit(documentContract, 'officeExportProgress', { ...progress, ref }),
      ),
  }),
  register() {
    for (const name of DOCUMENT_SKILLS) registerBuiltinSkill({ name, files: [] });
    registerCommandDomain(documentDomain);
    registerDocumentReader({
      skill: DOCUMENT_SKILL,
      dependency: documentDependency,
      verify: () => verifyDocumentRuntime(),
      prepare: prepareDocumentFile,
    });
  },
});
