import { beforeEach, describe, expect, it } from 'vitest';
import {
  httpsResolvers,
  lookupAddresses,
  lookupName,
} from '../../../../../src/modules/deploy/main/domains/dns';
import { provideTestHostPorts } from '../../../../core/host-mock';
import { fakePlatform, respond } from '../fake-platform';

const signal = () => new AbortController().signal;
const [cloudflare, alibaba] = httpsResolvers;
const query = (endpoint: string, name: string, type: number) =>
  `${endpoint}?name=${encodeURIComponent(name)}&type=${type}`;

beforeEach(() => {
  provideTestHostPorts({});
});

describe('DNS lookups for domain checks', () => {
  it('asks a public resolver over HTTPS and follows a CNAME', async () => {
    const platform = fakePlatform().on('GET', query(cloudflare!, 'www.mine.test', 5), {
      Status: 0,
      Answer: [{ name: 'www.mine.test.', type: 5, data: 'Site.Example.App.' }],
    });

    await expect(lookupName('www.mine.test', signal())).resolves.toEqual([
      { type: 'CNAME', value: 'site.example.app' },
    ]);
    expect(platform.calls[0]?.headers.accept).toBe('application/dns-json');
    expect(platform.pending()).toEqual([]);
  });

  it('reads A and AAAA records when the name has no CNAME', async () => {
    const platform = fakePlatform()
      .on('GET', query(cloudflare!, 'mine.test', 5), { Status: 0 })
      .on('GET', query(cloudflare!, 'mine.test', 1), {
        Status: 0,
        Answer: [{ name: 'mine.test.', type: 1, data: '198.51.100.4' }],
      })
      .on('GET', query(cloudflare!, 'mine.test', 28), { Status: 3 });

    await expect(lookupName('mine.test', signal())).resolves.toEqual([
      { type: 'A', value: '198.51.100.4' },
    ]);
    expect(platform.pending()).toEqual([]);
  });

  it('treats a name that does not exist as no records', async () => {
    fakePlatform()
      .on('GET', query(cloudflare!, 'gone.mine.test', 1), { Status: 3 })
      .on('GET', query(cloudflare!, 'gone.mine.test', 28), { Status: 3 });

    await expect(lookupAddresses('gone.mine.test', signal())).resolves.toEqual([]);
  });

  it('moves on to the next resolver when one cannot be reached or fails', async () => {
    const platform = fakePlatform()
      .on('GET', query(cloudflare!, 'mine.test', 1), respond('blocked', 403))
      .on('GET', query(alibaba!, 'mine.test', 1), {
        Status: 0,
        Answer: [{ name: 'mine.test.', type: 1, data: '203.0.113.9' }],
      })
      .on('GET', query(cloudflare!, 'mine.test', 28), { Status: 2 })
      .on('GET', query(alibaba!, 'mine.test', 28), { Status: 0, Answer: [] });

    await expect(lookupAddresses('mine.test', signal())).resolves.toEqual([
      { type: 'A', value: '203.0.113.9' },
    ]);
    expect(platform.pending()).toEqual([]);
  });

  it('keeps only answers of the type that was asked for', async () => {
    fakePlatform()
      .on('GET', query(cloudflare!, 'www.mine.test', 5), {
        Status: 0,
        Answer: [
          { name: 'other.mine.test.', type: 5, data: 'elsewhere.example.app.' },
          { name: 'www.mine.test.', type: 1, data: '198.51.100.4' },
        ],
      })
      .on('GET', query(cloudflare!, 'www.mine.test', 1), {
        Status: 0,
        Answer: [
          { name: 'www.mine.test.', type: 5, data: 'site.example.app.' },
          { name: 'site.example.app.', type: 1, data: '198.51.100.4' },
        ],
      })
      .on('GET', query(cloudflare!, 'www.mine.test', 28), { Status: 0 });

    await expect(lookupName('www.mine.test', signal())).resolves.toEqual([
      { type: 'A', value: '198.51.100.4' },
    ]);
  });
});
