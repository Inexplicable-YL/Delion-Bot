import { z } from 'zod';
import type { CommandDomain } from '../../../core/capabilities/commands';
import { tool } from '../../../core/capabilities/domain-tools';
import { prepareDocumentResource, releaseDocumentResource } from './resource-job';
import { resourceRefSchema } from '../../workspace/contract';
import { DOCUMENT_SKILL } from './reader-runtime';
import skill from './skill/SKILL.md?raw';
import script from './skill/scripts/read.py?raw';

export const documentDomain = {
  name: 'document',
  description: 'Prepare and clean up temporary files for the document-reading skill.',
  skill: {
    name: DOCUMENT_SKILL,
    files: [
      { path: 'SKILL.md', content: skill },
      { path: 'scripts/read.py', content: script },
    ],
  },
  commands: {
    prepare_document: tool(
      'prepareTemporaryFiles',
      'Prepare temporary files and tool paths for the document-reading skill. Requires the installed document components. This command neither parses the document nor copies it into the project.',
      z.object({ ref: resourceRefSchema }).strict(),
      ({ ref }, sessionId) => prepareDocumentResource(ref, sessionId),
    ),
    release_document: tool(
      'releaseTemporaryFiles',
      'Remove temporary input and output from prepare_document after you finish reading the text and images.',
      z.object({ jobId: z.string() }).strict(),
      async ({ jobId }, sessionId) => {
        await releaseDocumentResource(jobId, sessionId);
        return { released: true };
      },
    ),
  },
} satisfies CommandDomain;
