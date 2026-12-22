import { t } from '../../protocol/i18n';

const secretNames = new Set([
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'sessiontoken',
  'securitytoken',
  'oauth2bearer',
  'apikey',
  'xapikey',
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'passwd',
  'password',
  'passphrase',
  'privatekey',
  'credentials',
  'clientsecret',
  'secretaccesskey',
  'signature',
  'secret',
  'token',
]);

export function credentialField(field: string) {
  const normalized = field.toLowerCase().replace(/[-_.]/g, '');
  return (
    secretNames.has(normalized) ||
    /(?:^|[-_.])(?:secret|token|password|signature|api[-_]?key|private[-_]?key)$/i.test(field)
  );
}

const bearer = /\b((?:bearer|basic)\s+)([a-zA-Z0-9._~+/-]{8,}=*)/gi;
const urlCredentials = /([a-z][a-z\d+.-]*:\/\/)([^\s/@]+@)/gi;
const privateKey =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g;
const serviceToken =
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[A-Z0-9]{16})\b/g;
const headerValue =
  /(\b(?:authorization|proxy-authorization|x-api-key|cookie|set-cookie)\s*:\s*)([^\r\n"']+)/gi;
const queryValue = /([?&])([\w.-]+)(=)([^&#\s"'<>]+)/g;
const keyValue =
  /(^|[\s"'&?{,;])([a-zA-Z_][\w.-]{0,80})(["']?\s*(?:=|:)\s*)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s&;,'"}\]|<>]+)/g;
const flagValue = /(^|\s)(--?[a-zA-Z][\w-]*)([=\s]+)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s&;|<>]+)/g;
const curlUser = /(^|\s)(-u|--(?:proxy-)?user)([=\s]+)("[^"]*"|'[^']*'|[^\s&;|<>]+)/g;
const mask = '••••';

function hide(value: string) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  )
    return value[0] + mask + value[0];
  return mask;
}

function maskField(match: string, prefix: string, field: string, separator: string, value: string) {
  if (!credentialField(field.replace(/^-+/, ''))) return match;
  return prefix + field + separator + hide(value);
}

export function maskCredentials(text: string) {
  const masked = text
    .replace(privateKey, mask)
    .replace(serviceToken, mask)
    .replace(urlCredentials, '$1' + mask + '@')
    .replace(bearer, '$1' + mask)
    .replace(headerValue, '$1' + mask)
    .replace(queryValue, maskField)
    .replace(keyValue, maskField)
    .replace(flagValue, maskField);
  if (!/\bcurl(?:\.exe)?\b/i.test(masked)) return masked;
  return masked.replace(
    curlUser,
    (_match, prefix: string, flag: string, separator: string, value: string) =>
      prefix + flag + separator + hide(value),
  );
}

export function sensitiveValue(text: string) {
  return (
    maskCredentials(text) !== text ||
    /(?:\b(?:authorization|bearer|password|secret|token|api[-_]?key|cookie)\b["']?\s*[:=]|-----BEGIN [\w ]*PRIVATE KEY|(?:^|\s)-{1,2}(?:password|token|api[-_]?key|secret)\b)/i.test(
      text,
    )
  );
}

export function approvalPreview(fields: { label: string; value: string }[], reason?: string) {
  let hidden = false;
  const preview = fields.map(({ label, value }) => {
    const masked = maskCredentials(value);
    hidden ||= masked !== value;
    return { label, value: masked };
  });
  return {
    fields: preview,
    reason: hidden ? [reason, t('core.permission_masked')].filter(Boolean).join(' ') : reason,
  };
}
