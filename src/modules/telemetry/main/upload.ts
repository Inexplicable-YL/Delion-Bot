import { createHash } from 'node:crypto';

function proof(body: string, bits: number, signal: AbortSignal) {
  const seed = createHash('sha256').update(body).update('\n');
  const deadline = Date.now() + 1000;
  for (let nonce = 0; nonce < 1_000_000; nonce++) {
    if (nonce % 128 === 0 && (signal.aborted || Date.now() >= deadline)) break;
    const value = String(nonce);
    if (seed.copy().update(value).digest().readUInt16BE() >>> (16 - bits) === 0) return value;
  }
  throw new Error('work');
}

export async function upload(
  url: string,
  body: string,
  controller: AbortController,
  send: typeof fetch,
) {
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'Nisyro',
  };
  const post = () =>
    send(url, { method: 'POST', headers, credentials: 'omit', redirect: 'error', signal, body });
  let response = await post();
  await response.body?.cancel();
  if (response.status === 428) {
    const bits = Number(response.headers.get('X-Usage-Difficulty'));
    if (!Number.isInteger(bits) || bits < 1 || bits > 16) return false;
    headers['X-Usage-Work'] = proof(body, bits, signal);
    response = await post();
    await response.body?.cancel();
  }
  return response.ok;
}
