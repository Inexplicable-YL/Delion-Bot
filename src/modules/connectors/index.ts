import { t as i18nT } from '../../core/protocol/i18n';
import { defineModule } from '../../app/module';
import { invalidateSessions } from '../../core/agent/session/run';
import { hostPorts, registerSecretLabel } from '../../core/ports';
import { implement } from '../../core/protocol/contract';
import { provideManagedMcp } from '../../core/capabilities/mcp';
import { connectorsContract, provider, providerNames } from './contract';
import * as composio from './main/composio';
import * as pipedream from './main/pipedream';

const services = { composio, pipedream };

function active() {
  return provider.safeParse(hostPorts().secrets.read('connector-provider')).data ?? null;
}

export const connectorsModule = defineModule({
  id: 'connectors',
  register() {
    registerSecretLabel('composio', i18nT('connectors.composio_connector'));
    registerSecretLabel('pipedream', i18nT('connectors.pipedream_connector'));
    registerSecretLabel('connector-provider', i18nT('connectors.enabled_connector_vendors'));
    provideManagedMcp(async () => {
      const current = active();
      if (current === 'composio') return composio.mcp();
      if (current === 'pipedream') return pipedream.mcp().catch(() => []);
      return [];
    });
  },
  ipc: implement(connectorsContract, {
    status: () => ({
      active: active(),
      configured: {
        composio: Boolean(composio.saved()),
        pipedream: Boolean(pipedream.saved()),
      },
    }),
    async activate(next) {
      if (next && !services[next].saved())
        throw new Error(
          i18nT('connectors.please_configure_first', { value0: providerNames[next] }),
        );
      if (next) await hostPorts().secrets.write('connector-provider', next);
      else await hostPorts().secrets.remove('connector-provider');
      invalidateSessions();
    },
    async setup(input) {
      if (input.provider === 'composio') await composio.setup(input.key);
      else await pipedream.setup(input);
      invalidateSessions();
    },
    catalog: (name) => services[name].catalog(),
    accounts: (name) => services[name].accounts(),
    connect: ({ provider: name, slug }) => services[name].connect(slug),
    disconnect: ({ provider: name, id }) => services[name].disconnect(id),
  }),
});
