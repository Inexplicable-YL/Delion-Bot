import type { DocumentContent, WorkspaceEntry } from '../../../workspace/contract';
import { parseRemoteNodeId } from '../../../workspace/contract';
import { workspaceClient } from '../../../workspace/view';
import type { DocumentTabTarget } from './tab-id';

export interface ReadDocument {
  content: DocumentContent;
  entry: WorkspaceEntry | undefined;
  sourceId: string | null;
  watchesDisk: boolean;
}

export async function readDocument(
  target: DocumentTabTarget,
  entries: WorkspaceEntry[],
): Promise<ReadDocument> {
  if ('sourceId' in target)
    return {
      content: await workspaceClient.readSource(target.sourceId),
      entry: undefined,
      sourceId: target.sourceId,
      watchesDisk: false,
    };

  const remote = parseRemoteNodeId(target.entryId);
  if (remote)
    return {
      content: await workspaceClient.readRemoteDocument(remote),
      entry: undefined,
      sourceId: null,
      watchesDisk: false,
    };

  const entry = entries.find((item) => item.id === target.entryId);
  const sourceId = entry?.sourceId ?? null;
  return {
    content: sourceId
      ? await workspaceClient.readSource(sourceId)
      : await workspaceClient.read(target.entryId),
    entry,
    sourceId,
    watchesDisk: entry?.kind === 'file',
  };
}
