import { createHash } from 'node:crypto';
import { t } from '../../protocol/i18n';
import type { WebSearchEntry } from '../../protocol/capabilities';
import type { PermissionMode } from '../../protocol/agent';
import type { ScopedDirectory } from '../sandbox/mode';
import { targetKey } from '../../remote/transport';
import { deniedMessage } from './approve-tool';
import { networkTarget } from './network';
import { sensitiveValue } from './credentials';
import { sensitiveWrite } from './paths';
import { permissionGates } from './policy';
import { authorize } from './review';

export async function approveSearch(
  mode: PermissionMode,
  session: string,
  config: WebSearchEntry,
  query: string,
  signal: AbortSignal,
) {
  const sensitive = sensitiveValue(query);
  if (mode === 'full' || (!sensitive && permissionGates.webSearch[mode] !== 'ask')) return;
  const provider = config.provider === 'custom' ? new URL(config.url).origin : config.provider;
  const approval = await authorize({
    kind: 'tool',
    session,
    title: t('core.internet_search'),
    fields: [
      { label: t('core.parameters'), value: query },
      { label: t('core.service'), value: config.name + ' (' + provider + ')' },
    ],
    ...(sensitive
      ? { reason: t('core.permission_data') }
      : {
          grant: {
            keys: ['web-search:' + JSON.stringify([config.id, provider])],
            label: t('core.permission_search_with', { value0: provider }),
          },
        }),
    signal,
  });
  if (!approval.approved) throw new Error(deniedMessage('Search not approved', approval));
  signal.throwIfAborted();
}

export function pageApprovals(session: string, mode: PermissionMode, signal: AbortSignal) {
  const approved = new Set<string>();
  return async (url: URL, nonPublic: boolean, service?: 'DeepSeek') => {
    const sensitive = networkTarget(url) === 'credential';
    const decision =
      nonPublic || sensitive
        ? permissionGates.nonPublicWebFetch[mode]
        : permissionGates.webFetch[mode];
    if (decision === 'never') return;
    const identity = JSON.stringify([url.origin, nonPublic, service]);
    if (!sensitive && approved.has(identity)) return;
    await approvePage(session, url, signal, service, nonPublic);
    if (!sensitive) approved.add(identity);
  };
}

async function approvePage(
  session: string,
  url: URL,
  signal: AbortSignal,
  service?: 'DeepSeek',
  nonPublic = false,
) {
  const risk = networkTarget(url);
  const { origin } = url;
  const approval = await authorize({
    session,
    kind: 'tool',
    title: nonPublic ? t('core.read_non_public_network') : t('core.read_web_pages'),
    fields: [
      { label: t('core.web_page_address'), value: url.toString() },
      ...(service ? [{ label: t('core.service'), value: service }] : []),
    ],
    ...(risk === 'credential'
      ? { reason: t('core.permission_data') }
      : {
          grant: {
            keys: [
              (nonPublic ? 'private-web-fetch:' : 'web-fetch:') +
                origin +
                (service ? '@' + service : ''),
            ],
            label: service
              ? t('core.read_the_web_page_2', { value0: service, value1: origin })
              : t('core.read_the_page_for', { value0: origin }),
          },
        }),
    signal,
  });
  if (!approval.approved)
    throw new Error(
      deniedMessage(
        nonPublic ? 'Network access not approved' : 'Web page read not approved',
        approval,
      ),
    );
  signal.throwIfAborted();
}

export async function approveDownload(
  session: string,
  mode: PermissionMode,
  url: URL,
  root: ScopedDirectory,
  key: string,
  signal: AbortSignal,
) {
  const restricted = sensitiveWrite(key);
  const sensitive = restricted || networkTarget(url) === 'credential';
  if (
    mode === 'full' ||
    (!sensitive && permissionGates.download(mode, Boolean(root.remote)) !== 'ask')
  )
    return;
  const identity = root.remote ? targetKey(root.remote) : 'local';
  const filename = (root.remote ? root.remote.host + ': ' : '') + root.host + '/' + key;
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([url.origin, identity, root.host, key]))
    .digest('hex');
  const approval = await authorize({
    kind: 'tool',
    session,
    title: t('core.download_file'),
    fields: [
      { label: t('core.address'), value: url.toString() },
      { label: t('core.path'), value: filename },
    ],
    ...(sensitive
      ? { reason: t(restricted ? 'core.permission_sensitive_file' : 'core.permission_data') }
      : {
          grant: {
            keys: ['download:' + fingerprint],
            label: t('core.permission_download_to', { value0: url.origin, value1: filename }),
          },
        }),
    signal,
  });
  if (!approval.approved) return deniedMessage('Download not approved', approval);
  signal.throwIfAborted();
}
