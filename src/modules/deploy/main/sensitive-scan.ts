import { basename } from 'node:path';
import type { SensitiveFinding } from '../contract';
import { fileContent, MiB, type SiteFile } from './site-files';

const end = String.raw`(?:[\x60'"\s;]|\\[nr]|$)`;

interface Rule {
  id: string;
  keywords: string[];
  pattern: RegExp;
}

const rules: Rule[] = [
  {
    id: 'private-key',
    keywords: ['-----begin'],
    pattern:
      /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----[\s\S-]{64,}?KEY(?: BLOCK)?-----/i,
  },
  {
    id: 'aws-access-token',
    keywords: ['a3t', 'akia', 'asia', 'abia', 'acca'],
    pattern: /\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\b/,
  },
  { id: 'github-pat', keywords: ['ghp_'], pattern: /ghp_[0-9a-zA-Z]{36}/ },
  { id: 'github-fine-grained-pat', keywords: ['github_pat_'], pattern: /github_pat_\w{82}/ },
  { id: 'github-oauth', keywords: ['gho_'], pattern: /gho_[0-9a-zA-Z]{36}/ },
  { id: 'github-app-token', keywords: ['ghu_', 'ghs_'], pattern: /(?:ghu|ghs)_[0-9a-zA-Z]{36}/ },
  { id: 'github-refresh-token', keywords: ['ghr_'], pattern: /ghr_[0-9a-zA-Z]{36}/ },
  { id: 'gitlab-pat', keywords: ['glpat-'], pattern: /glpat-[\w-]{20}/ },
  {
    id: 'slack-bot-token',
    keywords: ['xoxb'],
    pattern: /xoxb-[0-9]{10,13}-[0-9]{10,13}[a-zA-Z0-9-]*/,
  },
  {
    id: 'slack-user-token',
    keywords: ['xoxp-', 'xoxe-'],
    pattern: /xox[pe](?:-[0-9]{10,13}){3}-[a-zA-Z0-9-]{28,34}/,
  },
  { id: 'slack-app-token', keywords: ['xapp'], pattern: /xapp-\d-[A-Z0-9]+-\d+-[a-z0-9]+/i },
  {
    id: 'stripe-access-token',
    keywords: ['sk_test', 'sk_live', 'sk_prod', 'rk_test', 'rk_live', 'rk_prod'],
    pattern: new RegExp(String.raw`\b((?:sk|rk)_(?:test|live|prod)_[a-zA-Z0-9]{10,99})${end}`),
  },
  {
    id: 'openai-api-key',
    keywords: ['t3blbkfj'],
    pattern: new RegExp(
      String.raw`\b(sk-(?:proj|svcacct|admin)-(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})\b|sk-[a-zA-Z0-9]{20}T3BlbkFJ[a-zA-Z0-9]{20})${end}`,
    ),
  },
  {
    id: 'anthropic-api-key',
    keywords: ['sk-ant-api03'],
    pattern: new RegExp(String.raw`\b(sk-ant-api03-[a-zA-Z0-9_\-]{93}AA)${end}`),
  },
  {
    id: 'gcp-api-key',
    keywords: ['aiza'],
    pattern: new RegExp(String.raw`\b(AIza[\w-]{35})${end}`),
  },
  {
    id: 'npm-access-token',
    keywords: ['npm_'],
    pattern: new RegExp(String.raw`\b(npm_[a-z0-9]{36})${end}`, 'i'),
  },
  { id: 'shopify-access-token', keywords: ['shpat_'], pattern: /shpat_[a-fA-F0-9]{32}/ },
  {
    id: 'digitalocean-pat',
    keywords: ['dop_v1_'],
    pattern: new RegExp(String.raw`\b(dop_v1_[a-f0-9]{64})${end}`),
  },
  {
    id: 'huggingface-access-token',
    keywords: ['hf_'],
    pattern: new RegExp(String.raw`\b(hf_[a-zA-Z]{34})${end}`),
  },
  { id: 'linear-api-key', keywords: ['lin_api_'], pattern: /lin_api_[a-zA-Z0-9]{40}/ },
  {
    id: 'sendgrid-api-token',
    keywords: ['sg.'],
    pattern: new RegExp(String.raw`\b(SG\.[a-zA-Z0-9=_\-.]{66})${end}`),
  },
  {
    id: 'alibaba-access-key-id',
    keywords: ['ltai'],
    pattern: new RegExp(String.raw`\b(LTAI[a-zA-Z0-9]{20})${end}`),
  },
  {
    id: 'postman-api-token',
    keywords: ['pmak-'],
    pattern: new RegExp(String.raw`\b(PMAK-[a-fA-F0-9]{24}-[a-fA-F0-9]{34})${end}`),
  },
  {
    id: 'databricks-api-token',
    keywords: ['dapi'],
    pattern: new RegExp(String.raw`\b(dapi[a-f0-9]{32}(?:-\d)?)${end}`),
  },
  {
    id: 'pypi-upload-token',
    keywords: ['pypi-ageichlwas5vcmc'],
    pattern: /pypi-AgEIcHlwaS5vcmc[\w-]{50,1000}/,
  },
];

const keyFiles = new Set([
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  '.npmrc',
  '.netrc',
  '.pgpass',
  '.git-credentials',
]);
const keyExtensions = /\.(p12|pfx|keystore|jks)$/i;

export const scanLimitBytes = 2 * MiB;

export function filenameRule(path: string): string | null {
  const name = basename(path);
  if (name.startsWith('.env')) return 'env-file';
  if (keyFiles.has(name)) return 'credential-file';
  if (keyExtensions.test(name)) return 'keystore-file';
  return null;
}

export function contentRules(text: string): string[] {
  const lower = text.toLowerCase();
  return rules
    .filter((rule) => rule.keywords.some((keyword) => lower.includes(keyword)))
    .filter((rule) => rule.pattern.test(text))
    .map((rule) => rule.id);
}

export async function scanFiles(files: SiteFile[]): Promise<SensitiveFinding[]> {
  const findings: SensitiveFinding[] = [];
  for (const file of files) {
    const byName = filenameRule(file.path);
    if (byName) findings.push({ path: file.path, rule: byName });
    if (file.size > scanLimitBytes) continue;
    const content = await fileContent(file);
    if (content.includes(0)) continue;
    for (const rule of contentRules(content.toString('utf8')))
      findings.push({ path: file.path, rule });
  }
  return findings;
}
