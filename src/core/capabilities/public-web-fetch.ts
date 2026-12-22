import { lookup } from 'node:dns/promises';
import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { hostVisibility, publicAddress } from '../agent/permissions/network';
import { Readable } from 'node:stream';

export async function fetchPublicWebPage(
  url: URL,
  options: RequestInit,
  approve?: (url: URL, nonPublic: boolean) => Promise<void>,
): Promise<Response> {
  const { body } = options;
  if (body != null && typeof body !== 'string') throw new TypeError('Invalid HTTP request body');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(hostname);
  const addresses = family
    ? [{ address: hostname, family }]
    : await lookup(hostname, { all: true });
  options.signal?.throwIfAborted();
  if (!addresses.length) throw new Error('The hostname did not resolve to an address.');
  const nonPublic =
    hostVisibility(url) !== 'public' || addresses.some(({ address }) => !publicAddress(address));
  if (!approve && (nonPublic || url.username || url.password))
    throw new Error('This request requires a public network address.');
  if (approve) await approve(url, nonPublic);
  options.signal?.throwIfAborted();
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const requestOptions: RequestOptions & { autoSelectFamily: true } = {
      agent: false,
      method: options.method,
      autoSelectFamily: true,
      headers: {
        ...Object.fromEntries(new Headers(options.headers)),
        'accept-encoding': 'identity',
        ...(body != null && { 'content-length': Buffer.byteLength(body).toString() }),
      },
      signal: options.signal ?? undefined,
      lookup(_hostname, opts, callback) {
        const { address, family } = addresses[0]!;
        if (opts.all) callback(null, addresses);
        else callback(null, address, family);
      },
    };
    const outgoing = request(url, requestOptions, (incoming) => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(incoming.headers))
        if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      const status = incoming.statusCode ?? 500;
      const noBody =
        options.method === 'HEAD' || status === 204 || status === 205 || status === 304;
      if (noBody) incoming.resume();
      resolve(
        new Response(
          noBody
            ? null
            : (Readable.toWeb(incoming, {
                strategy: { highWaterMark: 1, size: () => 1 },
              }) as ReadableStream<Uint8Array>),
          {
            status,
            headers,
          },
        ),
      );
    });
    outgoing.once('error', reject);
    outgoing.end(body ?? undefined);
  });
}
