import { randomUUID } from 'node:crypto';
import type { McpOAuthState } from '@earendil-works/pi-mcp/oauth';
import { expect, it } from 'vitest';
import { mcpOAuth } from '../../../src/core/capabilities/mcp-oauth';
import { hostPorts } from '../../../src/core/ports';
import '../host-mock';

it('lets an in-flight refresh save rotated tokens before disposal aborts the store', async () => {
  const id = randomUUID();
  const serverUrl = 'https://example.com/mcp';
  const oauth = mcpOAuth(id, serverUrl);
  const rotated = {
    serverUrl,
    tokens: { access_token: 'new-access', refresh_token: 'new-refresh', token_type: 'Bearer' },
  } satisfies McpOAuthState;
  const gate = Promise.withResolvers<void>();
  const refresh = oauth.store.withRefreshLock(async () => {
    await oauth.store.load();
    await gate.promise;
    await oauth.store.save(rotated);
  });
  let disposed = false;
  const disposing = oauth.dispose().then(() => {
    disposed = true;
  });
  await Promise.resolve();
  expect(disposed).toBe(false);

  gate.resolve();
  await refresh;
  await disposing;

  expect(disposed).toBe(true);
  expect(hostPorts().secrets.read('mcp-oauth-' + id)).toBe(JSON.stringify(rotated));
});
