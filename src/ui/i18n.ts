import { useSyncExternalStore } from 'react';
import {
  getLocale,
  intlDateTimeFormat,
  intlRelativeTimeFormat,
  registerLocaleMessages,
  setLocale,
  subscribeLocale,
  t,
  translate,
  type Locale,
  type MessageCatalog,
  type MessageValues,
} from '../core/protocol/i18n';

export {
  getLocale,
  intlDateTimeFormat,
  intlRelativeTimeFormat,
  registerLocaleMessages,
  setLocale,
  subscribeLocale,
  t,
  translate,
  type Locale,
  type MessageCatalog,
  type MessageValues,
};

export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}
