import { z } from 'zod';
import { defineContract } from '../../core/protocol/contract';

export const librarySources = ['share', 'upload', 'reply'] as const;

export type LibrarySource = (typeof librarySources)[number];

const libraryUploadKind = z.enum(['attachment', 'file']);
export type LibraryUploadKind = z.infer<typeof libraryUploadKind>;

export interface LibraryItem {
  path: string;
  name: string;
  folder: string;
  size: number;
  modifiedAt: string;
  createdAt: string;
  source: LibrarySource;
  sessionId: string;
  sessionTitle: string;
}

export const libraryContract = defineContract('library', {
  items: { input: z.undefined(), output: z.custom<LibraryItem[]>() },
  upload: {
    input: libraryUploadKind,
    output: z.object({ sessionId: z.string(), paths: z.array(z.string()) }).nullable(),
  },
});

export function libraryPreviewUrl(item: Pick<LibraryItem, 'path' | 'modifiedAt' | 'size'>) {
  return `delion-resource://library/${encodeURIComponent(item.path)}?v=${encodeURIComponent(item.modifiedAt)}-${item.size}`;
}
