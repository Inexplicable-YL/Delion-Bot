import { createHash } from 'node:crypto';
import { t } from '../../protocol/i18n';
import type { ToolConfirmation } from './approve-tool';
import { networkTarget } from './network';
import { sensitiveValue, credentialField } from './credentials';
import { sensitivePath } from './paths';

const commitments = new Set([
  'send',
  'reply',
  'forward',
  'publish',
  'post',
  'share',
  'invite',
  'notify',
  'broadcast',
  'deploy',
  'merge',
  'approve',
  'submit',
  'purchase',
  'buy',
  'pay',
  'charge',
  'transfer',
  'refund',
  'order',
  'book',
  'sign',
  'grant',
  'revoke',
  'upload',
  'export',
  'delete',
  'remove',
  'erase',
  'purge',
  'drop',
  'destroy',
  'cancel',
  'reset',
  'overwrite',
  'execute',
  'exec',
  'shell',
]);

const selectors = new Set(['action', 'method', 'operation', 'verb']);
const executionKeys = new Set([
  'command',
  'script',
  'shell',
  'webhook',
  'recipient',
  'recipients',
  'bcc',
  'cc',
]);

function externalEffect(name: string) {
  const words = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/);
  return words.some((word) => commitments.has(word));
}

function inspectArguments(input: unknown) {
  const pending = [input];
  let external = false;
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === 'string') {
      if (sensitiveValue(value)) return 'data';
      if (/^https?:\/\//i.test(value)) {
        const url = URL.parse(value);
        if (!url || networkTarget(url) !== 'public') return 'data';
      } else if (sensitivePath(value)) return 'data';
    } else if (value && typeof value === 'object') {
      for (const [field, entry] of Object.entries(value)) {
        const key = field.toLowerCase().replaceAll(/[-_]/g, '');
        if (credentialField(field)) return 'data';
        if (executionKeys.has(key)) external = true;
        if (selectors.has(key) && typeof entry === 'string' && externalEffect(entry))
          external = true;
        pending.push(entry);
      }
    }
  }
  if (external) return 'effect';
}

export function connectorConfirmation(
  source: { name: string; domain?: string },
  tool: string,
  approvalKey: string,
  args: unknown,
  verifiedRead: boolean,
  decision: 'ask' | 'review' | 'never',
): ToolConfirmation | undefined {
  const risk = inspectArguments(args);
  if (decision === 'never' && !risk) return;
  const connector = source.domain ? source.name + ' (' + source.domain + ')' : source.name;
  const parameters = JSON.stringify(args ?? {});
  const confirmation = {
    title: t('core.call_connector'),
    fields: [
      { label: t('core.connector'), value: connector },
      { label: t('core.tools'), value: tool },
      { label: t('core.parameters'), value: parameters },
    ],
  };
  if (risk === 'data') return { ...confirmation, reason: t('core.permission_data') };
  const label = t('core.calling', { value0: source.name, value1: tool });
  if (risk === 'effect') return { ...confirmation, reason: t('core.permission_effect') };
  if (verifiedRead) return { ...confirmation, grant: { keys: [approvalKey], label } };
  if (externalEffect(tool)) return { ...confirmation, reason: t('core.permission_effect') };
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([approvalKey, source.domain, tool, parameters]))
    .digest('hex');
  return {
    ...confirmation,
    grant: {
      keys: ['connector-call:' + fingerprint],
      label: t('core.permission_same_arguments', {
        value0: label,
        value1: fingerprint.slice(0, 8),
      }),
    },
    ...(decision === 'review' && { review: { connector, tool, arguments: args } }),
  };
}
