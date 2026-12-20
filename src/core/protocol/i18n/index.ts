import { messages as english } from './en-us';
import { messages as chinese } from './zh-cn';

export type Locale = 'zh-CN' | 'en-US';
export type MessageValues = Record<string, unknown>;
export type MessageCatalog = Readonly<Record<string, string>>;

const storageKey = 'nisyro.locale';
const listeners = new Set<() => void>();
const catalogs: Record<Locale, Record<string, string>> = {
  'zh-CN': { ...chinese },
  'en-US': { ...english },
};
const sourceKeys = new Map(Object.entries(chinese).map(([key, value]) => [value, key]));
const browser = globalThis as typeof globalThis & {
  document?: { documentElement: { lang: string } };
  localStorage?: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  };
};

function storedLocale(): Locale {
  return browser.localStorage?.getItem(storageKey) === 'en-US' ? 'en-US' : 'zh-CN';
}

let activeLocale: Locale = storedLocale();

function interpolate(template: string, values: MessageValues, locale: Locale): string {
  return template.replace(
    /\{(\w+)(?:,\s*plural,\s*one\s*\{([^{}]*)\}\s*other\s*\{([^{}]*)\})?\}/g,
    (match, key: string, one: string | undefined, other: string | undefined) => {
      if (!Object.hasOwn(values, key)) return match;
      const value = values[key];
      if (one === undefined) return String(value);
      const count = Number(value);
      const form = new Intl.PluralRules(locale).select(count);
      return (form === 'one' ? one : other!).replaceAll(
        '#',
        new Intl.NumberFormat(locale).format(count),
      );
    },
  );
}

export function translate(locale: Locale, message: string, values: MessageValues = {}): string {
  const key = catalogs[locale]?.[message] === undefined ? sourceKeys.get(message) : undefined;
  const template =
    catalogs[locale]?.[message] ?? (key ? catalogs[locale]?.[key] : undefined) ?? message;
  return interpolate(template, values, locale);
}

export function getLocale(): Locale {
  return activeLocale;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setLocale(locale: Locale): void {
  if (browser.document?.documentElement) browser.document.documentElement.lang = locale;
  if (activeLocale === locale) return;
  activeLocale = locale;
  browser.localStorage?.setItem(storageKey, locale);
  for (const listener of listeners) listener();
}

export function registerLocaleMessages(locale: Locale, messages: MessageCatalog): void {
  catalogs[locale] = { ...catalogs[locale], ...messages };
  for (const listener of listeners) listener();
}

export function t(message: string, values?: MessageValues): string {
  return translate(activeLocale, message, values);
}

export function intlDateTimeFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(activeLocale, options);
}

export function intlRelativeTimeFormat(
  options: Intl.RelativeTimeFormatOptions,
): Intl.RelativeTimeFormat {
  return new Intl.RelativeTimeFormat(activeLocale, options);
}
