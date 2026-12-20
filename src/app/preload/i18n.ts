import { ipcRenderer } from 'electron';
import { setLocale, t } from '../../core/protocol/i18n';

const storedLocale =
  typeof ipcRenderer.sendSync === 'function'
    ? (ipcRenderer.sendSync('window:locale') as unknown)
    : 'zh-CN';
setLocale(storedLocale === 'en-US' ? 'en-US' : 'zh-CN');

if (typeof ipcRenderer.on === 'function')
  ipcRenderer.on('window:locale-changed', (_event, locale: unknown) => {
    setLocale(locale === 'en-US' ? 'en-US' : 'zh-CN');
  });

export { t };
