import { agentContract } from '../../../core/protocol/agent';
import { capabilitiesContract } from '../../../core/protocol/capabilities';
import { createClient, subscribe } from '../../../core/protocol/contract';
import { llmContract } from '../../../core/protocol/llm';
import { chatContract } from '../../chat/contract';
import { settingsContract } from '../contract';

const bridge = typeof window === 'undefined' ? undefined : window.delionBot?.bridge;

export const settingsClient = createClient(settingsContract, bridge);
export const agentClient = createClient(agentContract, bridge);
export const capabilitiesClient = createClient(capabilitiesContract, bridge);
export const chatClient = createClient(chatContract, bridge);
export const llmClient = createClient(llmContract, bridge);

export function onWebSearchChanged(listener: () => void): () => void {
  return subscribe(capabilitiesContract, bridge, 'webSearchChanged', listener);
}
