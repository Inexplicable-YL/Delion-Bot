import { ipcRenderer } from 'electron';
import { channelsOf, eventChannelsOf, type Bridge } from '../../core/protocol/contract';
import { contracts } from '../contracts';
import { t } from './i18n';

const channels = new Set(contracts.flatMap(channelsOf));
const eventChannels = new Set(contracts.flatMap(eventChannelsOf));

export const bridge: Bridge = {
  invoke(channel, input) {
    if (!channels.has(channel)) return Promise.reject(new Error(t('preload.this_feature_isn_t')));
    return ipcRenderer.invoke(channel, input);
  },
  subscribe(channel, listener) {
    if (!eventChannels.has(channel)) throw new Error(t('preload.unregistered_event', { channel }));
    void ipcRenderer.invoke('contract:subscribe');
    const handler = (_event: unknown, payload: unknown) => listener(payload);
    ipcRenderer.on(channel, handler);
    return () => {
      ipcRenderer.removeListener(channel, handler);
    };
  },
};
