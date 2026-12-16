import { defineModule } from '../../app/module';
import { registerCommandDomain } from '../../core/capabilities/commands';
import { registerSiteDeployer } from '../../core/capabilities/site-deploy';
import { registerSecretLabel } from '../../core/ports';
import { implement } from '../../core/protocol/contract';
import { deployContract, providerNames, type DeployedSite } from './contract';
import { deploySchema } from './data/schema';
import { adapterFor } from './main/adapters';
import { deployDomain } from './main/agent';
import {
  CREDENTIALS_NAMESPACE,
  DEFAULT_NAMESPACE,
  credentialStatus,
  removeCredential,
  saveCredential,
  setDefaultProvider,
} from './main/credentials';
import { confirmationFields, prepareDeploy, runDeploy, siteDeployer } from './main/deploy';
import { DeployError } from './main/errors';
import { getSite, listSites } from './main/registry';
import { removeSite } from './main/remove';

export type { DeployedSite };

function described(error: unknown): Error {
  if (error instanceof DeployError) {
    const { failure } = error;
    const where = failure.provider ? `${providerNames[failure.provider]}：` : '';
    return new Error(`${where}${failure.message}${failure.retryable ? '（可稍后重试）' : ''}`);
  }
  return error instanceof Error ? error : new Error(String(error));
}

async function preparedFor(id: string, signal: AbortSignal) {
  const site = getSite(id);
  return prepareDeploy(
    { path: site.workspaceDir, projectName: site.name, siteId: site.id, spa: site.lastState.spa },
    [site.workspaceDir],
    signal,
    () => {},
  );
}

export const deployModule = defineModule({
  id: 'deploy',
  schema: deploySchema,
  register() {
    registerSecretLabel(CREDENTIALS_NAMESPACE, '网站发布平台凭据');
    registerSecretLabel(DEFAULT_NAMESPACE, '默认网站发布平台');
    registerCommandDomain(deployDomain);
    registerSiteDeployer(siteDeployer);
  },
  ipc: implement(deployContract, {
    sites: listSites,
    async remove({ id, localOnly }) {
      const result = await removeSite(id, { localOnly });
      if (!result.ok) throw described(new DeployError(result.error));
      return {
        message: 'message' in result ? result.message : '已移除本机登记，平台上的项目保留。',
      };
    },
    async preview(id) {
      try {
        const prepared = await preparedFor(id, AbortSignal.timeout(60_000));
        return {
          siteId: id,
          provider: prepared.provider,
          name: prepared.name,
          fileCount: prepared.files.length,
          totalBytes: prepared.files.reduce((sum, file) => sum + file.size, 0),
          ignored: prepared.bundle.ignored,
          findings: prepared.findings,
          notices: confirmationFields(prepared)
            .filter((field) => field.label === '提示' || field.label === '公开范围')
            .map((field) => field.value),
        };
      } catch (error) {
        throw described(error);
      }
    },
    async redeploy(id) {
      try {
        const prepared = await preparedFor(id, AbortSignal.timeout(60_000));
        const { site } = await runDeploy(prepared, {
          sessionId: null,
          projectId: null,
          signal: new AbortController().signal,
          progress: () => {},
        });
        return site;
      } catch (error) {
        throw described(error);
      }
    },
    credentials: credentialStatus,
    async saveCredential(input) {
      try {
        return await saveCredential(input, (provider, credential) =>
          adapterFor(provider).verify(credential as never, AbortSignal.timeout(20_000)),
        );
      } catch (error) {
        throw described(error);
      }
    },
    removeCredential,
    setDefault: setDefaultProvider,
  }),
});
