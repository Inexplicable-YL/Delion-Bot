import { Resolver } from 'node:dns/promises';
import { hostPorts } from '../../../../core/ports';

export interface Answer {
  type: 'CNAME' | 'A' | 'AAAA';
  value: string;
}

const missing = new Set(['ENOTFOUND', 'ENODATA', 'ESERVFAIL', 'NOTFOUND', 'NODATA']);

const typeCodes: Record<Answer['type'], number> = { A: 1, AAAA: 28, CNAME: 5 };

export const httpsResolvers = [
  'https://cloudflare-dns.com/dns-query',
  'https://dns.alidns.com/resolve',
  'https://dns.google/resolve',
];

interface HttpsReply {
  Status?: number;
  Answer?: { name?: string; type?: number; data?: string }[];
}

const clean = (value: string) => value.replace(/\.$/, '').toLowerCase();

async function overHttps(
  endpoint: string,
  name: string,
  type: Answer['type'],
  signal: AbortSignal,
): Promise<Answer[]> {
  const response = await hostPorts().network.fetch(
    `${endpoint}?name=${encodeURIComponent(name)}&type=${typeCodes[type]}`,
    {
      headers: { Accept: 'application/dns-json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
    },
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const reply = (await response.json()) as HttpsReply;
  if (reply.Status === 3) return [];
  if (reply.Status !== 0) throw new Error(`DNS status ${String(reply.Status)}`);
  return (reply.Answer ?? []).flatMap((answer) =>
    answer.type === typeCodes[type] &&
    answer.data &&
    (type !== 'CNAME' || clean(answer.name ?? '') === clean(name))
      ? [{ type, value: clean(answer.data) }]
      : [],
  );
}

async function overSystem(name: string, type: Answer['type'], signal: AbortSignal) {
  const resolver = new Resolver({ timeout: 3_000, tries: 2 });
  const cancel = () => resolver.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const values =
      type === 'CNAME'
        ? await resolver.resolveCname(name)
        : type === 'A'
          ? await resolver.resolve4(name)
          : await resolver.resolve6(name);
    return values.map((value) => ({ type, value: clean(value) }));
  } catch (error) {
    const code = (error as { code?: string }).code ?? '';
    if (missing.has(code)) return [];
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

async function ask(name: string, type: Answer['type'], signal: AbortSignal): Promise<Answer[]> {
  for (const endpoint of httpsResolvers) {
    signal.throwIfAborted();
    try {
      return await overHttps(endpoint, name, type, signal);
    } catch {
      signal.throwIfAborted();
    }
  }
  return overSystem(name, type, signal);
}

const addresses = async (name: string, signal: AbortSignal) => {
  const [v4, v6] = await Promise.all([ask(name, 'A', signal), ask(name, 'AAAA', signal)]);
  return [...v4, ...v6];
};

export async function lookupName(name: string, signal: AbortSignal): Promise<Answer[]> {
  const cname = await ask(name, 'CNAME', signal);
  return cname.length ? cname : addresses(name, signal);
}

export function lookupAddresses(name: string, signal: AbortSignal): Promise<Answer[]> {
  return addresses(name, signal);
}
