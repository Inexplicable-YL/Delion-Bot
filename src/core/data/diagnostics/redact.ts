import { homedir } from 'node:os';

export const REDACTED = '[redacted]';

export type RedactionRule =
  'secret' | 'credential-url' | 'email' | 'path' | 'address' | 'url' | 'content' | 'key';

export type RedactionCounts = Partial<Record<RedactionRule, number>>;

export interface RedactionLimits {
  depth: number;
  items: number;
  keys: number;
  text: number;
}

const defaultLimits: RedactionLimits = { depth: 6, items: 50, keys: 64, text: 4096 };

const secretKeys = new Set([
  'authorization',
  'proxyauthorization',
  'auth',
  'cookie',
  'setcookie',
  'password',
  'passwd',
  'passphrase',
  'pwd',
  'secret',
  'token',
  'apikey',
  'credential',
  'credentials',
  'privatekey',
  'accesskey',
  'accesskeyid',
  'sessionkey',
  'signature',
  'webhook',
]);

const secretSuffixes = [
  'password',
  'passphrase',
  'secret',
  'apikey',
  'token',
  'credential',
  'credentials',
  'privatekey',
  'secretkey',
  'accesskey',
  'authorization',
  'cookie',
  'webhookurl',
];

const contentKeys = new Set([
  'prompt',
  'systemprompt',
  'content',
  'body',
  'requestbody',
  'responsebody',
  'messages',
  'history',
  'arguments',
  'args',
  'toolinput',
  'tooloutput',
  'stdout',
  'stderr',
  'command',
  'summary',
  'thinking',
  'headers',
  'env',
]);

const normalizedKey = (key: string) => key.toLowerCase().replace(/[^a-z\d]/g, '');

export function isSecretKey(key: string): boolean {
  const name = normalizedKey(key);
  return secretKeys.has(name) || secretSuffixes.some((suffix) => name.endsWith(suffix));
}

export function isContentKey(key: string): boolean {
  return contentKeys.has(normalizedKey(key));
}

type Replacement = string | ((...parts: string[]) => string);

const placeholders = new Set(['null', 'undefined', 'true', 'false', REDACTED]);

const textRules: readonly (readonly [RedactionRule, RegExp, Replacement])[] = [
  [
    'secret',
    /-----BEGIN [A-Z\d ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z\d ]{0,40}PRIVATE KEY-----|$)/g,
    REDACTED,
  ],
  [
    'secret',
    /\b((?:proxy-)?authorization|(?:set-)?cookie|x-api-key)(["']?\s{0,4}[:=]\s{0,4}["']?)[^\r\n"']{1,4096}/gi,
    (_match, name, separator) => `${name}${separator}${REDACTED}`,
  ],
  ['secret', /\bBearer:?\s{1,4}[\w.~+/=-]{6,}/gi, `Bearer ${REDACTED}`],
  ['secret', /\bBasic\s{1,4}[A-Za-z\d+/]{16,}={0,2}/g, `Basic ${REDACTED}`],
  ['secret', /\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]{0,2048})?/g, REDACTED],
  ['secret', /\b(?:sk|pk|rk|ak)[-_][\w-]{12,}/g, REDACTED],
  [
    'secret',
    /\b(?:gh[opsur]_|github_pat_|glpat-|npm_|hf_|gsk_|dop_v1_|xai-|pplx-|nvapi-|tvly-|r8_|fw_|whsec_|AQ\.)[\w-]{16,}/g,
    REDACTED,
  ],
  ['secret', /\b[\da-f]{32}\.[A-Za-z\d]{12,}/g, REDACTED],
  [
    'secret',
    /\bhttps:\/\/(?:hooks\.slack\.com\/(?:services|workflows|triggers)|(?:[a-z]{1,20}\.)?discord(?:app)?\.com\/api\/(?:v\d{1,3}\/)?webhooks|open\.(?:feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook)\/[^\s"'<>]{1,1024}/gi,
    REDACTED,
  ],
  ['secret', /\bxox[a-z]-[\w-]{10,}/g, REDACTED],
  ['secret', /\b(?:AKIA|ASIA|LTAI|AKID)[A-Za-z\d]{12,}/g, REDACTED],
  ['secret', /\b(?:AIza|ya29\.)[\w-]{20,}/g, REDACTED],
  [
    'credential-url',
    /\b([a-z][a-z\d+.-]{0,20}:\/\/)[^\s/@"'<>]{1,512}@/gi,
    (_match, scheme) => `${scheme}${REDACTED}@`,
  ],
  [
    'secret',
    /([?&](?:key|sig|code|auth|sign|ticket|x-amz-[\w-]{1,40})=)([^\s&"'#<>]{1,4096})/gi,
    (_match, name) => `${name}${REDACTED}`,
  ],
  [
    'secret',
    /([\w-]{0,40}(?:token|secret|password|passwd|passphrase|api[ _-]?key|access[_-]?key|private[_-]?key|signature|credential)(?: provided)?)(\\{0,3}["']?\s{0,4}[=:]\s{0,4}\\{0,3}["']?)([^\s&"',;)}\]]{1,4096})/gi,
    (match, name, separator, value) =>
      placeholders.has(value.toLowerCase()) ? match : `${name}${separator}${REDACTED}`,
  ],
  [
    'secret',
    /\b(token|key)(\s{1,4})(?=[\w.~+/=-]{0,64}\d)[\w.~+/=-]{20,}/gi,
    (_match, name, space) => `${name}${space}${REDACTED}`,
  ],
  ['email', /[\w.+-]{1,64}@(?:[A-Za-z\d-]{1,63}\.){1,4}[A-Za-z]{2,24}\b/g, '[email]'],
  [
    'path',
    /(?<![\w.])(?:[A-Za-z]:)?(?:\\{1,2}|\/)(?:Users|home)(?:\\{1,2}|\/)(?!Public\b|Shared\b)[^\\/\s"'`<>|:*?]{1,128}/gi,
    '~',
  ],
  [
    'address',
    /(?<![\w.])(?!127\.0\.0\.1(?!\d)|0\.0\.0\.0(?!\d))(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\w.])/g,
    '[address]',
  ],
];

function appPath(path: string): string {
  const start = path.search(/app\.asar[\\/]/);
  return start < 0 ? '[path]' : `[app]/${path.slice(start)}`;
}

const strictRules: typeof textRules = [
  ['url', /\b(?:https?|wss?|ssh):\/\/[^\s"'`<>()]{1,2048}/gi, '[url]'],
  [
    'path',
    /(["'`])((?:file:\/{2,3})?(?:[A-Za-z]:[\\/]|~[\\/]|\\\\|\/)[^"'`\r\n]{1,1024})\1/g,
    (_match, quote, path) => `${quote}${appPath(path)}${quote}`,
  ],
  [
    'path',
    /(?<![\w.~:/\\\]])(?:file:\/{2,3})?(?:[A-Za-z]:[\\/]|~[\\/]|\\\\|\/)(?:[^\r\n"'`<>|*?:]{0,1024}[\\/])?(?:[^\\/\r\n"'`<>|*?:()]{1,255}\.[A-Za-z\d]{1,10}(?![\w.])|[^\s\\/"'`<>|*?:()]{1,255})/g,
    appPath,
  ],
  ['address', /\b(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.){2,8}[a-z]{2,24}\b(?![\\/])/gi, '[host]'],
];

interface ProtectedValue {
  value: string;
  rule: RedactionRule;
  pattern?: RegExp;
}

const maxProtected = 256;
let protectedValues: ProtectedValue[] = [];

function protect(next: ProtectedValue) {
  if (protectedValues.some(({ value }) => value === next.value)) return;
  protectedValues = [next, ...protectedValues.slice(0, maxProtected - 1)];
}

export function protectHost(destination: string): void {
  const host = destination.slice(destination.lastIndexOf('@') + 1);
  if (host.length < 3 || host === 'localhost' || host === '127.0.0.1') return;
  const pattern = new RegExp(`(?<![\\w.-])${escapeExpression(host)}(?![\\w-])`, 'gi');
  protect({ value: host, rule: 'address', pattern });
}

export function protectSecret(secret: string): void {
  if (secret.length >= 6) protect({ value: secret, rule: 'secret' });
}

function collectSecrets(value: unknown, secret: boolean, depth: number) {
  if (typeof value === 'string') {
    const token = value.slice(value.lastIndexOf(' ') + 1);
    if (secret && token.length >= 8 && !/^[a-z]+(?:[-_][a-z]+)*$/.test(token)) protectSecret(token);
  } else if (value !== null && typeof value === 'object' && depth < defaultLimits.depth)
    for (const [key, item] of Object.entries(value))
      collectSecrets(item, secret || key === 'key' || isSecretKey(key), depth + 1);
}

export function protectSecrets(plaintext: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    parsed = plaintext;
  }
  collectSecrets(parsed, typeof parsed !== 'object', 0);
}

function escapeExpression(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function homeExpression(home: string): RegExp | undefined {
  const parts = home.split(/[\\/]+/).filter(Boolean);
  if (parts.length < 2) return undefined;
  const lead = /^[\\/]/.test(home) ? '(?:\\\\{1,2}|/)' : '';
  return new RegExp(
    lead +
      parts
        .map(
          (part) => `(?:${escapeExpression(part)}|${escapeExpression(encodeURIComponent(part))})`,
        )
        .join('(?:\\\\{1,2}|/)') +
      '(?![\\w.-])',
    'gi',
  );
}

export function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = limit;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${text.slice(0, end)}…[+${text.length - end}]`;
}

export class Redactor {
  readonly counts: RedactionCounts = {};
  private readonly home: RegExp | undefined;
  private readonly limits: RedactionLimits;
  private readonly rules: typeof textRules;

  constructor(
    options: { home?: string; limits?: Partial<RedactionLimits>; strict?: boolean } = {},
  ) {
    this.rules = options.strict ? [...textRules, ...strictRules] : textRules;
    this.home = homeExpression(options.home ?? homedir());
    this.limits = { ...defaultLimits, ...options.limits };
  }

  private count(rule: RedactionRule) {
    this.counts[rule] = (this.counts[rule] ?? 0) + 1;
  }

  text(input: string, limit = this.limits.text): string {
    const bounded = input.length > limit * 4 ? clip(input, limit * 4) : input;
    let output = bounded;
    for (const { pattern, rule, value } of protectedValues)
      output = output.replaceAll(pattern ?? value, () => {
        this.count(rule);
        return rule === 'secret' ? REDACTED : '[host]';
      });
    if (this.home)
      output = output.replace(this.home, () => {
        this.count('path');
        return '~';
      });
    for (const [rule, pattern, replacement] of this.rules)
      output = output.replace(pattern, (...parts: unknown[]) => {
        const match = String(parts[0]);
        const next =
          typeof replacement === 'string'
            ? replacement
            : replacement(...parts.map((part) => (typeof part === 'string' ? part : '')));
        if (next !== match) this.count(rule);
        return next;
      });
    return clip(output, limit);
  }

  value(input: unknown): unknown {
    return this.visit(input, 0, new Set());
  }

  private visit(input: unknown, depth: number, seen: Set<object>): unknown {
    switch (typeof input) {
      case 'string':
        return this.text(input);
      case 'number':
        return Number.isFinite(input) ? input : String(input);
      case 'boolean':
        return input;
      case 'bigint':
        return input.toString();
    }
    if (input === null) return null;
    if (typeof input !== 'object') return undefined;
    if (seen.has(input)) return '[circular]';
    if (depth >= this.limits.depth) return '[truncated]';
    seen.add(input);
    try {
      return this.object(input, depth, seen);
    } finally {
      seen.delete(input);
    }
  }

  private object(input: object, depth: number, seen: Set<object>): unknown {
    if (input instanceof Error) return this.error(input, depth, seen);
    if (input instanceof Date)
      return Number.isNaN(input.getTime()) ? '[invalid date]' : input.toISOString();
    if (ArrayBuffer.isView(input)) return `[binary ${input.byteLength}]`;
    if (input instanceof ArrayBuffer) return `[binary ${input.byteLength}]`;
    if (input instanceof Map) return `[map ${input.size}]`;
    if (input instanceof Set) return `[set ${input.size}]`;
    if (Array.isArray(input)) {
      const items = input.slice(0, this.limits.items).map((item) => {
        const next = this.visit(item, depth + 1, seen);
        return next === undefined ? null : next;
      });
      if (input.length > items.length) items.push(`[+${input.length - items.length}]`);
      return items;
    }
    const output: Record<string, unknown> = {};
    const keys = Object.keys(input);
    for (const key of keys.slice(0, this.limits.keys)) {
      const name = this.text(key, 128);
      let value: unknown;
      try {
        value = Reflect.get(input, key);
      } catch {
        output[name] = '[unreadable]';
        continue;
      }
      if (value === undefined || value === null) {
        if (value === null) output[name] = null;
        continue;
      }
      if (isSecretKey(key) && typeof value !== 'boolean') {
        this.count('key');
        output[name] = REDACTED;
        continue;
      }
      if (isContentKey(key) && typeof value !== 'number' && typeof value !== 'boolean') {
        this.count('content');
        output[name] = typeof value === 'string' ? `[omitted ${value.length}]` : '[omitted]';
        continue;
      }
      const next = this.visit(value, depth + 1, seen);
      if (next !== undefined) output[name] = next;
    }
    if (keys.length > this.limits.keys) output['…'] = `[+${keys.length - this.limits.keys}]`;
    return output;
  }

  failure(error: unknown): Record<string, unknown> {
    if (error instanceof Error) return this.error(error);
    return typeof error === 'string'
      ? { name: 'string', message: this.text(error, 1024) }
      : { name: error === null ? 'null' : typeof error, value: this.value(error) };
  }

  error(error: Error, depth = 0, seen = new Set<object>()): Record<string, unknown> {
    const read = (key: string) => errorField(error, key);
    const label = (value: unknown, limit: number) =>
      this.text(typeof value === 'string' ? value : `[${typeof value}]`, limit);
    const code = read('code');
    const stack = read('stack');
    const cause = read('cause');
    return {
      name: label(read('name'), 128),
      message: label(read('message'), 1024),
      ...((typeof code === 'string' || typeof code === 'number') && {
        code: typeof code === 'string' ? this.text(code, 64) : code,
      }),
      ...(typeof stack === 'string' && stack && { stack: this.text(stack, 8192) }),
      ...(cause !== undefined &&
        depth < this.limits.depth && { cause: this.visit(cause, depth + 1, seen) }),
    };
  }
}

export function errorField(error: Error, key: string): unknown {
  try {
    return Reflect.get(error, key);
  } catch {
    return '[unreadable]';
  }
}

export function errorCode(error: unknown): string {
  try {
    return knownCode(error);
  } catch {
    return 'UNKNOWN';
  }
}

function knownCode(error: unknown): string {
  if (error && typeof error === 'object') {
    if ('errcode' in error && typeof error.errcode === 'number') return sqliteCode(error.errcode);
    if (
      'code' in error &&
      typeof error.code === 'string' &&
      /^[A-Z][A-Z\d_]{1,63}$/.test(error.code)
    )
      return error.code;
  }
  const name: unknown = error instanceof Error ? error.name : undefined;
  return typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name) ? name : 'UNKNOWN';
}

const sqliteCodes: Record<number, string> = {
  1: 'SQLITE_ERROR',
  5: 'SQLITE_BUSY',
  6: 'SQLITE_LOCKED',
  8: 'SQLITE_READONLY',
  10: 'SQLITE_IOERR',
  11: 'SQLITE_CORRUPT',
  13: 'SQLITE_FULL',
  14: 'SQLITE_CANTOPEN',
  19: 'SQLITE_CONSTRAINT',
  787: 'SQLITE_CONSTRAINT_FOREIGNKEY',
};

function sqliteCode(value: number): string {
  return sqliteCodes[value] ?? sqliteCodes[value & 0xff] ?? 'SQLITE_ERROR';
}
