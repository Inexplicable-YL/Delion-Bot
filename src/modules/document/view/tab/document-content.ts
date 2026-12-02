import type { DocumentContent, WorkspaceEntry } from '../../../workspace/contract';
import { parseRemoteNodeId } from '../../../workspace/contract';
import { workspaceClient } from '../../../workspace/view';
import { documentClient } from '../client';
import type { DocumentTabTarget } from './tab-id';

export interface ReadDocument {
  content: DocumentContent;
  entry: WorkspaceEntry | undefined;
  watchesDisk: boolean;
}

export async function readDocument(
  target: DocumentTabTarget,
  entries: WorkspaceEntry[],
): Promise<ReadDocument> {
  const remote = parseRemoteNodeId(target.entryId);
  if (remote)
    return {
      content: await workspaceClient.readRemoteDocument(remote),
      entry: undefined,
      watchesDisk: false,
    };

  const entry = entries.find((item) => item.id === target.entryId);
  return {
    content: await documentClient.read(target.entryId),
    entry,
    watchesDisk: entry?.kind === 'file',
  };
}
