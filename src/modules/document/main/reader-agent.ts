import { z } from 'zod';
import type { CommandDomain } from '../../../core/capabilities/commands';
import { tool } from '../../../core/capabilities/domain-tools';
import { prepareDocumentResource, releaseDocumentResource } from './resource-job';
import { resourceRefSchema } from '../../workspace/contract';
import { DOCUMENT_SKILL } from './mineru';
import skill from './skill/SKILL.md?raw';

export const documentDomain = {
  name: 'document',
  description:
    'Parse documents with MinerU and clean up the temporary results for the document-reading skill.',
  skill: {
    name: DOCUMENT_SKILL,
    files: [{ path: 'SKILL.md', content: skill }],
  },
  commands: {
    prepare_document: tool(
      'prepareTemporaryFiles',
      "Upload a PDF, Word, PowerPoint, or Excel file to MinerU and return the parsed Markdown and image paths for the document-reading skill. Requires the user's MinerU token. This command does not copy the document into the project.",
      z.object({ ref: resourceRefSchema }).strict(),
      ({ ref }, sessionId) => prepareDocumentResource(ref, sessionId),
    ),
    release_document: tool(
      'releaseTemporaryFiles',
      'Remove the temporary files from prepare_document after you finish reading the text and images.',
      z.object({ jobId: z.string() }).strict(),
      async ({ jobId }, sessionId) => {
        await releaseDocumentResource(jobId, sessionId);
        return { released: true };
      },
    ),
  },
} satisfies CommandDomain;
