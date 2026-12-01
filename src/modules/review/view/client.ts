import { agentContract } from '../../../core/protocol/agent';
import { createClient } from '../../../core/protocol/contract';
import { reviewContract } from '../contract';

const bridge = typeof window === 'undefined' ? undefined : window.delionBot?.bridge;

export const agentClient = createClient(agentContract, bridge);
export const reviewClient = createClient(reviewContract, bridge);
