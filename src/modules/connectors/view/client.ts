import { capabilitiesContract } from '../../../core/protocol/capabilities';
import { createClient } from '../../../core/protocol/contract';

const bridge = typeof window === 'undefined' ? undefined : window.nisyro?.bridge;

export const capabilitiesClient = createClient(capabilitiesContract, bridge);
