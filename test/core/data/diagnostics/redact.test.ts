import { describe, expect, it } from 'vitest';
import {
  errorCode,
  protectHost,
  protectSecret,
  protectSecrets,
  Redactor,
} from '../../../../src/core/data/diagnostics/redact';

const letters = (length: number) => 'aB3'.repeat(length).slice(0, length);

describe('Redactor', () => {
  it.each([
    ['provider key', `sk-${letters(32)}`],
    ['GitHub token', `ghp_${letters(36)}`],
    ['cloud access key', `AKIA${'A1'.repeat(8)}`],
    ['bearer header', `Bearer ${letters(24)}`],
    ['JSON web token', `eyJ${letters(12)}.eyJ${letters(12)}.${letters(20)}`],
    ['assignment', `api_key="${letters(20)}"`],
    ['query parameter', `https://host.test/v1?access_token=${letters(20)}&x=1`],
    ['escaped JSON key', `{\\"apiKey\\":\\"${letters(20)}\\"}`],
    ['rejected key message', `Incorrect API key provided: ${letters(20)}`],
    ['bearer with a colon', `Bearer: ${letters(24)}`],
    ['bare token', `rejected token ${letters(30)}`],
    ['xAI key', `xai-${letters(40)}`],
    ['Replicate token', `r8_${letters(37)}`],
    ['two-part key', `${'0a'.repeat(16)}.${letters(16)}`],
    ['Slack webhook', `https://hooks.slack.com/services/T0/B0/${letters(24)}`],
    ['Feishu webhook', `https://open.feishu.cn/open-apis/bot/v2/hook/${letters(24)}`],
    ['key parameter', `https://host.test/v1?key=${letters(20)}`],
    ['signature parameter', `https://host.test/file?x=1&sig=${letters(20)}`],
    ['private key', `-----BEGIN PRIVATE KEY-----\n${letters(40)}\n-----END PRIVATE KEY-----`],
  ])('removes a %s without leaving part of it behind', (_name, text) => {
    const redactor = new Redactor();
    const output = redactor.text(`before ${text} after`);
    expect(output).toContain('[redacted]');
    expect(output).not.toContain(letters(8));
    expect(output).not.toContain('A1A1A1');
    expect(Object.values(redactor.counts).reduce((sum, count) => sum + count, 0)).toBeGreaterThan(
      0,
    );
  });

  it('removes URL credentials, email addresses, home paths and IP addresses', () => {
    const redactor = new Redactor({ home: '/home/alice' });
    expect(
      redactor.text(
        `git clone https://alice:${letters(12)}@git.test/x from alice@example.com at /home/alice/work on 10.2.3.4`,
      ),
    ).toBe('git clone https://[redacted]@git.test/x from [email] at ~/work on [address]');
  });

  it('omits content and secret fields but keeps their counts', () => {
    const redactor = new Redactor();
    expect(
      redactor.value({
        prompt: 'private question',
        accessToken: letters(20),
        messages: 12,
        nested: { stdout: 'private output', code: 'ENOENT' },
      }),
    ).toEqual({
      prompt: '[omitted 16]',
      accessToken: '[redacted]',
      messages: 12,
      nested: { stdout: '[omitted 14]', code: 'ENOENT' },
    });
    expect(redactor.counts).toEqual({ content: 2, key: 1 });
  });

  it('bounds deep, long, circular and unreadable values', () => {
    const redactor = new Redactor({ limits: { depth: 2, items: 2, keys: 3, text: 8 } });
    const value: Record<string, unknown> = {
      list: [1, 2, 3],
      text: 'x'.repeat(100),
      get broken() {
        throw new Error('no access');
      },
      extra: 1,
    };
    const output = redactor.value(value) as Record<string, unknown>;
    expect(output).toMatchObject({ list: [1, 2, '[+1]'], broken: '[unreadable]', '…': '[+1]' });
    expect(String(output.text).length).toBeLessThan(20);
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(redactor.value(loop)).toEqual({ self: '[circular]' });
  });

  it('replaces every absolute path and address in strict mode but keeps app frames', () => {
    const redactor = new Redactor({ strict: true, home: '/home/alice' });
    const output = redactor.text(
      [
        "ENOENT: no such file, open 'D:\\Client files\\secret plan.docx'",
        'at run (/opt/Nisyro/resources/app.asar/dist/main/index.cjs:10:5)',
        'request to https://gateway.internal.test/v1/chat failed',
        'loaded /srv/customer/data.json',
      ].join('\n'),
    );
    expect(output).toBe(
      [
        "ENOENT: no such file, open '[path]'",
        'at run ([app]/app.asar/dist/main/index.cjs:10:5)',
        'request to [url] failed',
        'loaded [path]',
      ].join('\n'),
    );
  });

  it('replaces whole paths with spaces and host names in strict mode', () => {
    const redactor = new Redactor({ strict: true });
    for (const [text, expected] of [
      ['cannot read C:\\Work\\Acme Merger\\secret plan.docx', 'cannot read [path]'],
      ['cannot read ~\\OneDrive - Contoso Ltd\\x.txt', 'cannot read [path]'],
      ['cannot read \\\\fileserver\\Client files\\a.txt', 'cannot read [path]'],
      ['build01.acme-corp.internal closed the channel', '[host] closed the channel'],
      ['TypeError in redact.test.ts', 'TypeError in [host]'],
      ['node 24.22.1 on win32', 'node 24.22.1 on win32'],
    ] as const)
      expect(redactor.text(text)).toBe(expected);
  });

  it('removes saved secrets and remote hosts whatever they look like', () => {
    protectSecrets(
      JSON.stringify({
        providers: [{ id: 'openai', baseUrl: 'https://api.test', apiKey: 'plain words 77' }],
        connector: { key: 'Custom$Key(1)' },
        credentials: { provider: 'cloudflare' },
      }),
    );
    protectSecrets('composio');
    protectSecret('hunter2 pass');
    protectHost('deploy@build01');
    const redactor = new Redactor();
    expect(
      redactor.text('got Custom$Key(1) and hunter2 pass from build01, not build012 or composio'),
    ).toBe('got [redacted] and [redacted] from [host], not build012 or composio');
    expect(redactor.text('openai via cloudflare')).toBe('openai via cloudflare');
  });

  it('describes an error with unusable fields instead of failing', () => {
    const redactor = new Redactor();
    const error = new Error('x');
    Object.defineProperty(error, 'message', { value: { status: 500 } });
    Object.defineProperty(error, 'name', { value: undefined });
    Object.defineProperty(error, 'stack', {
      get() {
        throw new Error('no stack');
      },
    });
    expect(redactor.failure(error)).toMatchObject({
      name: '[undefined]',
      message: '[object]',
      stack: '[unreadable]',
    });
    expect(errorCode(error)).toBe('UNKNOWN');
  });

  it('stays fast on long hostile input', () => {
    const redactor = new Redactor({ strict: true });
    const started = performance.now();
    for (const text of [
      'a.'.repeat(50_000),
      'token'.repeat(20_000),
      '/'.repeat(100_000),
      '"'.repeat(100_000),
      '/ '.repeat(50_000),
      '/a b'.repeat(25_000),
      '\\'.repeat(100_000),
      'a1.'.repeat(30_000),
      `key ${'a'.repeat(100_000)}`,
    ])
      redactor.text(text, 50_000);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

it('maps native and SQLite failures to stable codes', () => {
  expect(errorCode(Object.assign(new Error('x'), { code: 'ENOSPC' }))).toBe('ENOSPC');
  expect(errorCode(Object.assign(new Error('x'), { code: 'ERR_SQLITE_ERROR', errcode: 5 }))).toBe(
    'SQLITE_BUSY',
  );
  expect(errorCode('plain text')).not.toContain('plain text');
});
