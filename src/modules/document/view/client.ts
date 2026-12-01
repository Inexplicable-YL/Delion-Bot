import { createClient, subscribe, type EventPayload } from '../../../core/protocol/contract';
import { documentContract } from '../contract';

const bridge = typeof window === 'undefined' ? undefined : window.delionBot?.bridge;

export const documentClient = createClient(documentContract, bridge);

export function onDocumentEvent<K extends keyof (typeof documentContract)['events'] & string>(
  name: K,
  listener: (payload: EventPayload<typeof documentContract, K>) => void,
): () => void {
  return subscribe(documentContract, bridge, name, listener);
}
