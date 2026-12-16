import { createHash, createHmac } from 'node:crypto';

export function cosEncode(value: string) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

const hmac = (key: string, value: string) => createHmac('sha1', key).update(value).digest('hex');

export interface CosSignInput {
  secretId: string;
  secretKey: string;
  method: string;
  pathname: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  start: number;
  end: number;
}

function pairs(values: Record<string, string>) {
  return Object.entries(values)
    .map(([key, value]) => [cosEncode(key.toLowerCase()), cosEncode(value)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

export function cosSigningParts(input: Omit<CosSignInput, 'secretId' | 'secretKey'>) {
  const keyTime = `${input.start};${input.end}`;
  const query = pairs(input.query ?? {});
  const headers = pairs(input.headers ?? {});
  const joined = (list: (readonly [string, string])[]) =>
    list.map(([key, value]) => `${key}=${value}`).join('&');
  const httpString = `${input.method.toLowerCase()}\n${input.pathname}\n${joined(query)}\n${joined(headers)}\n`;
  return {
    keyTime,
    headerList: headers.map(([key]) => key).join(';'),
    paramList: query.map(([key]) => key).join(';'),
    httpString,
    stringToSign: `sha1\n${keyTime}\n${createHash('sha1').update(httpString).digest('hex')}\n`,
  };
}

export function cosAuthorization(input: CosSignInput) {
  const parts = cosSigningParts(input);
  const signature = hmac(hmac(input.secretKey, parts.keyTime), parts.stringToSign);
  return [
    'q-sign-algorithm=sha1',
    `q-ak=${input.secretId}`,
    `q-sign-time=${parts.keyTime}`,
    `q-key-time=${parts.keyTime}`,
    `q-header-list=${parts.headerList}`,
    `q-url-param-list=${parts.paramList}`,
    `q-signature=${signature}`,
  ].join('&');
}
