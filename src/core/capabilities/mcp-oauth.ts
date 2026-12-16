import type {
  McpOAuthServerStore,
  McpOAuthState,
  OAuthChallenge,
} from '@earendil-works/pi-mcp/oauth';
import { hostPorts } from '../ports';

export function mcpOAuth(id: string, serverUrl: string) {
  const namespace = 'mcp-oauth-' + id;
  const lifetime = new AbortController();
  let pending = Promise.resolve();
  let challenge: OAuthChallenge | undefined;
  const store: McpOAuthServerStore = {
    load() {
      lifetime.signal.throwIfAborted();
      const saved = hostPorts().secrets.read(namespace);
      if (!saved) return;
      const state = JSON.parse(saved) as McpOAuthState;
      if (state.serverUrl === serverUrl) return state;
    },
    save(state) {
      lifetime.signal.throwIfAborted();
      hostPorts().secrets.write(namespace, JSON.stringify(state));
    },
    withRefreshLock(fn) {
      const result = pending.then(fn);
      pending = result.then(
        () => {},
        () => {},
      );
      return result;
    },
  };
  const client = { serverUrl, store, clientName: 'Delion Bot', settings: {} };
  return {
    serverUrl,
    dispose: () => lifetime.abort(),
    async provider() {
      const { createMcpAuthProvider } = await import('@earendil-works/pi-mcp/oauth');
      return createMcpAuthProvider({
        ...client,
        settings: () => client.settings,
        onChallenge(value) {
          challenge = value;
        },
      });
    },
    async signIn(open: (url: string) => Promise<void>) {
      lifetime.signal.throwIfAborted();
      const oauth = await import('@earendil-works/pi-mcp/oauth');
      const { callback, redirectUrl } = await oauth.listenForLoopbackSignIn(client);
      try {
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(180_000)]);
        signal.throwIfAborted();
        const options = { ...client, challenge, redirectUrl, signal };
        const authorization = await oauth.startMcpSignIn(options);
        if (authorization.kind === 'redirect') {
          const url = new URL(authorization.authorizationUrl);
          if (
            url.protocol !== 'https:' &&
            !(
              url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
            )
          )
            throw new Error('不支持的授权地址');
          signal.throwIfAborted();
          const [response] = await Promise.all([
            oauth.waitForLoopbackSignIn({ callback, authorization, signal }),
            open(url.href),
          ]);
          await oauth.completeMcpSignIn({ ...options, authorization, response });
        }
        challenge = undefined;
      } finally {
        await callback.close();
      }
    },
  };
}
