import { EventEmitter } from 'node:events';
import type { AuthProvider, JsonRpcMessage, McpTransport } from '@earendil-works/pi-mcp';

export async function sseTransport(
  serverUrl: URL,
  headers: Record<string, string>,
  auth?: AuthProvider,
): Promise<McpTransport> {
  const { SseDecoder } = await import('@earendil-works/pi-ai/utils/sse');
  const {
    McpAuthRequiredError,
    McpHttpError,
    McpConnectionClosedError,
    McpSessionExpiredError,
    parseJsonRpcMessage,
  } = await import('@earendil-works/pi-mcp');
  const events = new EventEmitter<{ message: [JsonRpcMessage]; failure: [Error]; close: [] }>();
  const lifetime = new AbortController();
  let endpoint: URL;

  async function request(url: URL, signal: AbortSignal, message?: JsonRpcMessage) {
    const fields = new Headers(headers);
    if (message) fields.set('Content-Type', 'application/json');
    else fields.set('Accept', 'text/event-stream');
    for (let attempt = 0; ; attempt++) {
      const token = await auth?.token();
      if (token) fields.set('Authorization', 'Bearer ' + token);
      signal.throwIfAborted();
      const response = await fetch(url, {
        method: message ? 'POST' : 'GET',
        headers: fields,
        body: message && JSON.stringify(message),
        redirect: 'error',
        signal,
      });
      if (response.ok) return response;
      await response.body?.cancel();
      if (message && response.status === 404) throw new McpSessionExpiredError();
      if (
        response.status !== 401 &&
        !(
          response.status === 403 &&
          response.headers.get('www-authenticate')?.includes('insufficient_scope')
        )
      )
        throw new McpHttpError(response.status, 'MCP SSE HTTP ' + response.status);
      if (attempt || !auth?.onUnauthorized) throw new McpAuthRequiredError(response);
      await auth.onUnauthorized({ response, serverUrl, fetch, token });
    }
  }

  async function listen(ready: () => void) {
    const response = await request(serverUrl, lifetime.signal);
    if (
      !response.body ||
      response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
        'text/event-stream'
    )
      throw new Error('Expected an MCP event stream');
    const decoder = new SseDecoder();
    for await (const chunk of response.body) {
      for (const { event, data } of decoder.push(chunk)) {
        if (event === 'endpoint') {
          const url = new URL(data, serverUrl);
          if (url.origin !== serverUrl.origin)
            throw new Error('MCP endpoint must have the same origin');
          endpoint = url;
          ready();
        } else if (!event || event === 'message') {
          events.emit('message', parseJsonRpcMessage(JSON.parse(data)));
        }
      }
    }
    throw new McpConnectionClosedError();
  }

  async function close() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    events.emit('close');
  }

  return {
    start() {
      return new Promise<void>((resolve, reject) => {
        void listen(resolve).catch((error: unknown) => {
          reject(error);
          if (!lifetime.signal.aborted)
            events.emit('failure', error instanceof Error ? error : new Error(String(error)));
          void close();
        });
      });
    },
    async send(message, { signal } = {}) {
      const response = await request(
        endpoint,
        signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
        message,
      );
      await response.body?.cancel();
    },
    close,
    onMessage(listener) {
      events.on('message', listener);
      return () => events.off('message', listener);
    },
    onError(listener) {
      events.on('failure', listener);
      return () => events.off('failure', listener);
    },
    onClose(listener) {
      events.on('close', listener);
      return () => events.off('close', listener);
    },
  };
}
