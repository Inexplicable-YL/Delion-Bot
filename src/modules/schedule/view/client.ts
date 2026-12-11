import { createClient } from '../../../core/protocol/contract';
import { scheduleContract } from '../contract';

export const scheduleClient = createClient(scheduleContract, window.delionBot?.bridge);

export const scheduleListQuery = {
  queryKey: ['schedule', 'state', 'catalog'],
  queryFn: () => scheduleClient.state(),
};
