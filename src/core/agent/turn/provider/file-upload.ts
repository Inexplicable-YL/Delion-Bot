import { objectNode } from '../assembly/schema-cost';
import { waitFor } from './source';
import type { FileTransport } from './file-route';
import type { Attachment } from './attachment-plan';
const responseLimit = 65536;
function cancel(body: ReadableStream<Uint8Array> | null) {
  if (body && !body.locked) void body.cancel().catch(() => undefined);
}
async function responseData(response: Response, signal: AbortSignal) {
  const length = response.headers.get('content-length');
  if (
    !response.ok ||
    response.redirected ||
    !response.body ||
    (length !== null && (!/^\d+$/.test(length) || Number(length) > responseLimit))
  ) {
    cancel(response.body);
    return;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let complete = false;
  try {
    for (let count = 0; count < 1024; count++) {
      signal.throwIfAborted();
      const next = await waitFor(reader.read(), signal);
      if (next.done) {
        complete = true;
        break;
      }
      size += next.value.byteLength;
      if (size > responseLimit) return;
      if (next.value.byteLength) chunks.push(next.value);
    }
    if (!complete || !size) return;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    const parsed: unknown = JSON.parse(text);
    if (!objectNode(parsed) || parsed.error) return;
    if (
      Object.hasOwn(parsed, 'base_resp') &&
      (!objectNode(parsed.base_resp) || parsed.base_resp.status_code !== 0)
    )
      return;
    const id = objectNode(parsed.file) ? parsed.file.file_id : parsed.id;
    if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id)) return id;
  } finally {
    if (!complete) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
export async function upload(config: FileTransport, item: Attachment, signal: AbortSignal) {
  signal.throwIfAborted();
  const body = new FormData();
  body.set(
    'file',
    new Blob([Uint8Array.from(Buffer.from(item.data, 'base64'))], { type: item.mime }),
    'attachment.' + item.mime.slice(6),
  );
  body.set('purpose', 'vision');
  const pending = (config.fetch ?? fetch)(config.endpoint, {
    method: 'POST',
    redirect: 'error',
    body,
    headers: config.headers,
    signal,
  }).then((response) => {
    if (signal.aborted) cancel(response.body);
    return response;
  });
  const response = await waitFor(pending, signal);
  const id = await responseData(response, signal);
  if (id) return config.referenceScheme + id;
}
