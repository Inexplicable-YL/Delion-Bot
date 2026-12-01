import { defineModule } from '../../app/module';
import { registerCommandDomain } from '../../core/capabilities/commands';
import { registerDocumentReader } from '../../core/capabilities/documents';
import { implement } from '../../core/protocol/contract';
import { prepareDocumentFile } from '../workspace';
import { documentContract } from './contract';
import { exportDocument } from './main/export';
import { documentDomain } from './main/reader-agent';
import { DOCUMENT_SKILL, documentDependency, verifyDocumentRuntime } from './main/reader-runtime';

export { exportOfficePdf } from './main/office-export';
export { officeExportPreviewInfo, readOfficeExportLink } from './main/office-links';
export { classifyOfficeFile, officeZipMime } from './main/office-parse';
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
  ipc: implement(documentContract, { exportDocument }),
  register() {
    registerCommandDomain(documentDomain);
    registerDocumentReader({
      skill: DOCUMENT_SKILL,
      dependency: documentDependency,
      verify: () => verifyDocumentRuntime(),
      prepare: prepareDocumentFile,
    });
  },
});
