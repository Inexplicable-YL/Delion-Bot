import { defineModule } from '../../app/module';
import { registerCommandDomain } from '../../core/capabilities/commands';
import { registerDocumentReader } from '../../core/capabilities/documents';
import { emit } from '../../core/ports';
import { implement } from '../../core/protocol/contract';
import { prepareDocumentFile } from './main/resource-job';
import { documentContract } from './contract';
import { exportDocument } from './main/export';
import { exportOfficePdf } from './main/office-export';
import { documentDomain } from './main/reader-agent';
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
    exportDocument,
    exportOfficePdf: (ref) =>
      exportOfficePdf(ref, (progress) =>
        emit(documentContract, 'officeExportProgress', { ...progress, ref }),
      ),
  }),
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
