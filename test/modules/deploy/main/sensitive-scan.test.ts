import { describe, expect, it } from 'vitest';
import {
  contentRules,
  filenameRule,
  scanFiles,
  scanLimitBytes,
} from '../../../../src/modules/deploy/main/sensitive-scan';

const fake = {
  githubPat: ['ghp', '_', 'FAKE0'.repeat(7), 'X'].join(''),
  aws: ['AKIA', 'FAKE'.repeat(4)].join(''),
  stripe: ['sk', '_test_', 'fake'.repeat(5)].join(''),
  privateKey: [
    '-----BEGIN ',
    'PRIVATE KEY-----\n',
    'A'.repeat(64),
    '\n-----END ',
    'PRIVATE KEY-----',
  ].join(''),
  npm: ['npm', '_', 'f'.repeat(36)].join(''),
};

describe('filenameRule', () => {
  it('flags env files, credential files and keystores by name only', () => {
    expect(filenameRule('config/.env')).toBe('env-file');
    expect(filenameRule('.env.production')).toBe('env-file');
    expect(filenameRule('keys/id_ed25519')).toBe('credential-file');
    expect(filenameRule('.npmrc')).toBe('credential-file');
    expect(filenameRule('release.JKS')).toBe('keystore-file');
    expect(filenameRule('cert.p12')).toBe('keystore-file');
    expect(filenameRule('environment.html')).toBeNull();
    expect(filenameRule('id_rsa.pub')).toBeNull();
  });
});

describe('contentRules', () => {
  it('matches well-known token shapes', () => {
    expect(contentRules(`const token = "${fake.githubPat}";`)).toEqual(['github-pat']);
    expect(contentRules(`aws_key=${fake.aws}`)).toEqual(['aws-access-token']);
    expect(contentRules(`stripe("${fake.stripe}")`)).toEqual(['stripe-access-token']);
    expect(contentRules(fake.privateKey)).toEqual(['private-key']);
    expect(contentRules(`//registry:_authToken=${fake.npm}\n`)).toEqual(['npm-access-token']);
  });

  it('ignores ordinary page text and lookalike values that are too short', () => {
    expect(contentRules('<h1>Welcome</h1><p>ghp_short akia sk_test_</p>')).toEqual([]);
    expect(contentRules('-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----')).toEqual([]);
  });
});

describe('scanFiles', () => {
  it('reports only the path and rule id, never the matched text', async () => {
    const findings = await scanFiles([
      { path: 'index.html', size: 10, content: Buffer.from('<p>hello</p>') },
      { path: 'app.js', size: 60, content: Buffer.from(`fetch(u,{h:"${fake.githubPat}"})`) },
      { path: '.env', size: 4, content: Buffer.from('A=1') },
    ]);
    expect(findings).toEqual([
      { path: 'app.js', rule: 'github-pat' },
      { path: '.env', rule: 'env-file' },
    ]);
    expect(JSON.stringify(findings)).not.toContain(fake.githubPat);
  });

  it('skips binary files and files above the scan limit but still checks their names', async () => {
    const binary = Buffer.concat([Buffer.from(fake.githubPat), Buffer.from([0, 1, 2])]);
    const findings = await scanFiles([
      { path: 'image.png', size: binary.length, content: binary },
      { path: 'huge.p12', size: scanLimitBytes + 1, content: Buffer.from(fake.githubPat) },
    ]);
    expect(findings).toEqual([{ path: 'huge.p12', rule: 'keystore-file' }]);
  });
});
