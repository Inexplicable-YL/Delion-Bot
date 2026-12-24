import { t as i18nT } from '../protocol/i18n';
import type {
  McpOAuthServerStore,
  McpOAuthSettings,
  McpOAuthState,
  OAuthChallenge,
} from '@earendil-works/pi-mcp/oauth';
import { hostPorts } from '../ports';

export function mcpOAuth(id: string, serverUrl: string, settings: McpOAuthSettings = {}) {
  const namespace = 'mcp-oauth-' + id;
  const lifetime = new AbortController();
  const interactive = new AbortController();
  let pending = Promise.resolve();
  let disposing: Promise<void> | undefined;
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
      return hostPorts().secrets.write(namespace, JSON.stringify(state));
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
  const client = { serverUrl, store, clientName: 'Nisyro', settings };
  return {
    serverUrl,
    store,
    dispose() {
      interactive.abort();
      return (disposing ??= pending.then(() => lifetime.abort()));
    },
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
      interactive.signal.throwIfAborted();
      lifetime.signal.throwIfAborted();
      const oauth = await import('@earendil-works/pi-mcp/oauth');
      const { callback, redirectUrl } = await oauth.listenForLoopbackSignIn(client);
      try {
        const signal = AbortSignal.any([
          interactive.signal,
          lifetime.signal,
          AbortSignal.timeout(180_000),
        ]);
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
            throw new Error(i18nT('core.unsupported_authorization_address'));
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
