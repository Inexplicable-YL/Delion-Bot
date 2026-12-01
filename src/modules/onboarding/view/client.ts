import { capabilitiesContract } from '../../../core/protocol/capabilities';
import { createClient } from '../../../core/protocol/contract';
import { llmContract } from '../../../core/protocol/llm';
import { onboardingContract } from '../contract';

const bridge = typeof window === 'undefined' ? undefined : window.delionBot?.bridge;

export const onboardingClient = createClient(onboardingContract, bridge);
export const capabilitiesClient = createClient(capabilitiesContract, bridge);
export const llmClient = createClient(llmContract, bridge);
