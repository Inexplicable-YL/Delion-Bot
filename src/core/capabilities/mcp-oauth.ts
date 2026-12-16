import type {
  McpOAuthServerStore,
  McpOAuthState,
  OAuthChallenge,
} from '@earendil-works/pi-mcp/oauth';
import { hostPorts } from '../ports';

export function mcpOAuth(id: string, serverUrl: string) {
  const namespace = 'mcp-oauth-' + id;
  let pending = Promise.resolve();
  let challenge: OAuthChallenge | undefined;
  const store: McpOAuthServerStore = {
    load() {
      const saved = hostPorts().secrets.read(namespace);
      if (!saved) return;
      const state = JSON.parse(saved) as McpOAuthState;
      if (state.serverUrl === serverUrl) return state;
    },
    save(state) {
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
      if (!challenge) return;
      const oauth = await import('@earendil-works/pi-mcp/oauth');
      const { callback, redirectUrl } = await oauth.listenForLoopbackSignIn(client);
      try {
        const signal = AbortSignal.timeout(180_000);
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
