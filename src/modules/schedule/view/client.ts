import { createClient } from '../../../core/protocol/contract';
import { scheduleContract } from '../contract';

export const scheduleClient = createClient(scheduleContract, window.nisyro?.bridge);

export const scheduleListQuery = {
  queryKey: ['schedule', 'state', 'catalog'],
  queryFn: () => scheduleClient.state(),
};
