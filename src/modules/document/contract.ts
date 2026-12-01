import { z } from 'zod';
import { defineContract } from '../../core/protocol/contract';
import type { ResourceRef } from '../workspace/contract';

const title = z.string().trim().min(1).max(200);
const resourceRef = z.custom<ResourceRef>();

export interface OfficeExportProgress {
  phase: 'preparing' | 'converting' | 'writing';
  bytes?: number;
}

export interface OfficeExportEvent extends OfficeExportProgress {
  ref: ResourceRef;
}

export const documentContract = defineContract(
  'document',
  {
    exportDocument: {
      input: z.discriminatedUnion('format', [
        z.object({ format: z.literal('pdf'), title, html: z.string().max(200_000_000) }),
        z.object({ format: z.literal('md'), title, text: z.string().max(200_000_000) }),
        z.object({
          format: z.literal('docx'),
          title,
          bytes: z.instanceof(Uint8Array).refine((value) => value.byteLength > 0),
        }),
      ]),
      output: z.string().nullable(),
    },
    exportOfficePdf: { input: resourceRef, output: z.void() },
  },
  {
    officeExportProgress: z.custom<OfficeExportEvent>(),
  },
);
